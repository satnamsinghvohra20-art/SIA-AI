const MAX_MESSAGES = 80;
const MAX_MESSAGE_CHARS = 120_000;
const MAX_TOOLS = 80;
const MAX_TOOL_JSON_CHARS = 160_000;
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const LOCAL_RESPONSE_POLICY = "Follow the existing system instructions. Give only the concise final answer; do not narrate analysis or planning. If the user requests exact text or a specific format, follow it exactly. Use supplied tools for actions, and never say an action completed unless its tool result confirms completion. If an action cannot be verified, say so plainly.";

function cleanModelText(text) {
  return String(text || "")
    // Some local Qwen builds return the reasoning block without the opening
    // <think> marker, but still terminate it with </think>. Drop that leading
    // reasoning instead of showing it as Sia's user-facing answer.
    .replace(/^[\s\S]*?<\/think>\s*/i, "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}

function normalizeToolCall(call, index) {
  const name = call?.function?.name;
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(name)) {
    throw new Error("The local model returned an invalid tool call.");
  }
  let args = call.function.arguments ?? {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); }
    catch { throw new Error("The local model returned invalid tool arguments."); }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("The local model returned invalid tool arguments.");
  }
  return {
    id: typeof call.id === "string" && call.id ? call.id : `ollama_call_${Date.now()}_${index}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    throw new Error("The local model request has an invalid conversation length.");
  }
  let totalChars = 0;
  const toolNamesById = new Map();
  const normalized = messages.map((message) => {
    if (!message || !["system", "user", "assistant", "tool"].includes(message.role)) {
      throw new Error("The local model request contains an invalid message.");
    }
    if (message.content !== null && typeof message.content !== "string") {
      throw new Error("This local text model cannot process image, audio, or other non-text attachments.");
    }
    totalChars += message.content?.length || 0;
    const next = { role: message.role, content: message.content || "" };
    if (typeof message.name === "string") next.name = message.name.slice(0, 80);
    if (Array.isArray(message.tool_calls)) {
      next.tool_calls = message.tool_calls.map((call, index) => {
        const normalizedCall = normalizeToolCall(call, index);
        toolNamesById.set(normalizedCall.id, normalizedCall.function.name);
        totalChars += normalizedCall.function.arguments.length;
        return {
          function: {
            name: normalizedCall.function.name,
            arguments: JSON.parse(normalizedCall.function.arguments),
          },
        };
      });
    }
    if (message.role === "tool") {
      const toolName = typeof message.tool_name === "string"
        ? message.tool_name
        : toolNamesById.get(message.tool_call_id);
      if (toolName) next.tool_name = toolName.slice(0, 80);
    }
    return next;
  });
  if (totalChars > MAX_MESSAGE_CHARS) {
    throw new Error("The local model request exceeds the conversation size limit.");
  }
  return normalized;
}

function normalizeTools(tools) {
  if (tools === undefined) return undefined;
  if (!Array.isArray(tools) || tools.length > MAX_TOOLS) {
    throw new Error("The local model request has an invalid tool list.");
  }
  const serialized = JSON.stringify(tools);
  if (serialized.length > MAX_TOOL_JSON_CHARS) {
    throw new Error("The local model request exceeds the tool definition size limit.");
  }
  return tools;
}

function createLocalOllamaInference({
  fetchImpl = globalThis.fetch,
  baseUrl = process.env.OLLAMA_HOST && process.env.OLLAMA_HOST !== "127.0.0.1"
    ? `http://${process.env.OLLAMA_HOST}:${process.env.OLLAMA_PORT || 11434}`
    : DEFAULT_OLLAMA_URL,
  preferredModel = process.env.SIA_LOCAL_MODEL || "qwen3:4b-instruct",
  timeoutMs = 120_000,
} = {}) {
  // Share only discovery within this client. Each turn and tool request
  // still gets its own inference with its full, current context.
  let discovery;
  let selection;
  async function discover() {
    let tagsResponse;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        tagsResponse = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
        if (tagsResponse.ok || tagsResponse.status < 500 || attempt === 1) break;
      } catch {
        if (attempt === 1) throw new Error("Ollama is not reachable on this PC.");
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!tagsResponse.ok) throw new Error("Ollama is not reachable on this PC.");
    const tags = await tagsResponse.json().catch(() => null);
    const installed = Array.isArray(tags?.models) ? tags.models : [];
    if (!installed.length) {
      throw new Error("No local Ollama model is installed on this PC. Install a model, then retry.");
    }
    const matches = (candidate) => installed.find((model) => model?.name === candidate || model?.model === candidate);
    const selected = matches(preferredModel) || matches("qwen3:4b-instruct") || matches("qwen3:4b") || installed[0];
    const model = selected?.name || selected?.model;
    if (typeof model !== "string" || !model) throw new Error("Ollama did not report an installed model name.");

    selection = { model, expires: Date.now() + 60_000 };
    return model;
  }

  function selectModel() {
    if (selection && Date.now() < selection.expires) return selection.model;
    if (!discovery) discovery = discover().finally(() => { discovery = null; });
    return discovery;
  }

  return async function invokeLocalModel({ messages, tools, max_tokens = 1200, temperature = 0.2 } = {}) {
    const normalizedMessages = normalizeMessages(messages);
    const normalizedTools = normalizeTools(tools);
    if (typeof fetchImpl !== "function") throw new Error("The local Ollama client is unavailable.");

    const firstNonSystemMessage = normalizedMessages.findIndex((message) => message.role !== "system");
    const policyIndex = firstNonSystemMessage < 0 ? normalizedMessages.length : firstNonSystemMessage;
    normalizedMessages.splice(policyIndex, 0, { role: "system", content: LOCAL_RESPONSE_POLICY });

    const startedAt = Date.now();
    const model = await selectModel();
    const maxTokens = Math.max(32, Math.min(2048, Math.floor(Number(max_tokens) || 1200)));
    const temp = Math.max(0, Math.min(1, Number.isFinite(Number(temperature)) ? Number(temperature) : 0.2));
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: normalizedMessages,
          ...(normalizedTools?.length ? { tools: normalizedTools } : {}),
          stream: false,
          think: false,
          keep_alive: "5m",
          options: { num_predict: maxTokens, num_ctx: 8192, temperature: temp },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      if (selection?.model === model) selection = null;
      throw new Error("The local Ollama model did not finish in time.");
    }
    if (!response.ok) {
      if (selection?.model === model) selection = null;
      if (response.status === 404) throw new Error("The configured local Ollama model is unavailable.");
      throw new Error(`The local Ollama model returned HTTP ${response.status}.`);
    }
    const data = await response.json().catch(() => null);
    const reply = data?.message;
    if (!reply || (typeof reply.content !== "string" && !Array.isArray(reply.tool_calls))) {
      throw new Error("The local Ollama model returned an empty response.");
    }
    const content = cleanModelText(reply.content);
    const toolCalls = Array.isArray(reply.tool_calls) ? reply.tool_calls.map(normalizeToolCall) : [];
    if (!content.trim() && !toolCalls.length) throw new Error("The local Ollama model returned an empty response.");
    return {
      content,
      tool_calls: toolCalls,
      model: `ollama/${model}`,
      latencyMs: Date.now() - startedAt,
      usage: {
        prompt_tokens: Number.isFinite(data.prompt_eval_count) ? data.prompt_eval_count : null,
        completion_tokens: Number.isFinite(data.eval_count) ? data.eval_count : null,
      },
    };
  };
}

module.exports = { createLocalOllamaInference, normalizeMessages, normalizeToolCall };
