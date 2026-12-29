const test = require("node:test");
const assert = require("node:assert/strict");
const { createLocalOllamaInference } = require("../desktop-companion/localModel");

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("local Ollama inference selects an installed model and normalizes tool calls", async () => {
  const requests = [];
  const infer = createLocalOllamaInference({
    baseUrl: "http://ollama.test",
    preferredModel: "qwen3:4b",
    fetchImpl: async (url, options = {}) => {
      requests.push({ url, options });
      if (url.endsWith("/api/tags")) return jsonResponse({ models: [{ name: "qwen3:4b" }, { name: "other:latest" }] });
      return jsonResponse({
        model: "qwen3:4b",
        message: {
          role: "assistant",
          content: "private reasoning</think>Calculator action selected.",
          tool_calls: [{ function: { name: "open_app", arguments: { app: "calculator" } } }],
        },
        prompt_eval_count: 28,
        eval_count: 7,
      });
    },
  });
  const result = await infer({
    messages: [{ role: "user", content: "Open Calculator" }],
    tools: [{ type: "function", function: { name: "open_app", parameters: { type: "object" } } }],
  });
  const body = JSON.parse(requests[1].options.body);
  assert.equal(body.model, "qwen3:4b");
  assert.equal(body.stream, false);
  assert.equal(body.think, false);
  assert.match(body.messages[0].content, /concise final answer/i);
  assert.equal(result.model, "ollama/qwen3:4b");
  assert.equal(result.content, "Calculator action selected.");
  assert.equal(result.tool_calls[0].function.name, "open_app");
  assert.deepEqual(JSON.parse(result.tool_calls[0].function.arguments), { app: "calculator" });
  assert.equal(result.usage.prompt_tokens, 28);
});

test("local text model refuses multimodal payloads before contacting Ollama", async () => {
  let requests = 0;
  const infer = createLocalOllamaInference({ fetchImpl: async () => { requests += 1; return jsonResponse({}); } });
  await assert.rejects(infer({
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }],
  }), /cannot process image, audio, or other non-text attachments/i);
  assert.equal(requests, 0);
});

test("local inference explains when Ollama has no installed model", async () => {
  const infer = createLocalOllamaInference({
    fetchImpl: async () => jsonResponse({ models: [] }),
  });
  await assert.rejects(infer({ messages: [{ role: "user", content: "hello" }] }), /No local Ollama model is installed/i);
});

test("local inference retries one transient Ollama discovery failure", async () => {
  let tagAttempts = 0;
  const infer = createLocalOllamaInference({
    fetchImpl: async (url) => {
      if (url.endsWith("/api/tags")) {
        tagAttempts += 1;
        if (tagAttempts === 1) throw new Error("temporary connection reset");
        return jsonResponse({ models: [{ name: "qwen3:4b" }] });
      }
      return jsonResponse({ message: { role: "assistant", content: "Local answer." } });
    },
  });
  const result = await infer({ messages: [{ role: "user", content: "hello" }] });
  assert.equal(tagAttempts, 2);
  assert.equal(result.content, "Local answer.");
});

test("local inference reports Ollama unavailable after the discovery retry fails", async () => {
  let tagAttempts = 0;
  const infer = createLocalOllamaInference({
    fetchImpl: async () => {
      tagAttempts += 1;
      throw new Error("connection reset");
    },
  });
  await assert.rejects(infer({ messages: [{ role: "user", content: "hello" }] }), /Ollama is not reachable/i);
  assert.equal(tagAttempts, 2);
});

test("repeated and concurrent requests share model discovery but never replies or tool actions", async () => {
  let lookups = 0, calls = 0;
  const infer = createLocalOllamaInference({
    fetchImpl: async (url, options) => {
      if (url.endsWith("/api/tags")) {
        lookups++;
        return jsonResponse({ models: [{ name: lookups === 1 ? "first" : "replacement" }] });
      }
      ++calls;
      const body = JSON.parse(options.body);
      if (calls === 4) return { ok: false, status: 404 };
      return jsonResponse({ message: { content: body.messages.at(-1).content } });
    },
  });
  const ask = content => infer({ messages: [{ role: "user", content }] });
  const pair = await Promise.all([ask("one"), ask("two")]);
  assert.deepEqual(pair.map(reply => reply.content), ["one", "two"]);
  assert.equal((await ask("three")).content, "three");
  assert.equal(lookups, 1);
  await assert.rejects(ask("four"), /unavailable/);
  assert.equal(calls, 4);
  assert.equal((await ask("five")).model, "ollama/replacement");
  assert.equal(lookups, 2);
  assert.equal(calls, 5);
});

test("local inference prefers instruction-tuned Qwen3 for free local responses and tool use", async () => {
  let requestBody;
  const infer = createLocalOllamaInference({
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/tags")) return jsonResponse({ models: [{ name: "qwen2.5:3b" }, { name: "qwen3:4b" }, { name: "qwen3:4b-instruct" }] });
      requestBody = JSON.parse(options.body);
      return jsonResponse({ message: { role: "assistant", content: "Ready." } });
    },
  });
  await infer({ messages: [{ role: "user", content: "hello" }] });
  assert.equal(requestBody.model, "qwen3:4b-instruct");
  assert.equal(requestBody.think, false, "local requests should avoid thinking-only output where supported");
});

test("local inference falls back to the older Qwen3 model before unrelated installed models", async () => {
  let requestBody;
  const infer = createLocalOllamaInference({
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/tags")) return jsonResponse({ models: [{ name: "unrelated:latest" }, { name: "qwen3:4b" }] });
      requestBody = JSON.parse(options.body);
      return jsonResponse({ message: { role: "assistant", content: "Ready." } });
    },
  });
  await infer({ messages: [{ role: "user", content: "hello" }] });
  assert.equal(requestBody.model, "qwen3:4b");
});

test("local inference keeps tool arguments and tool-result names in Ollama's chat format", async () => {
  let chatBody;
  const infer = createLocalOllamaInference({
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/tags")) return jsonResponse({ models: [{ name: "qwen3:4b" }] });
      chatBody = JSON.parse(options.body);
      return jsonResponse({ message: { role: "assistant", content: "Done." } });
    },
  });
  await infer({
    messages: [
      { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "open_app", arguments: JSON.stringify({ app: "calculator" }) } }] },
      { role: "tool", tool_call_id: "call-1", content: "Opened calculator" },
      { role: "user", content: "Thanks" },
    ],
  });
  const assistantCall = chatBody.messages.find((message) => message.role === "assistant");
  const toolResult = chatBody.messages.find((message) => message.role === "tool");
  assert.deepEqual(assistantCall.tool_calls[0].function.arguments, { app: "calculator" });
  assert.equal(toolResult.tool_name, "open_app");
});

test("local inference rejects oversized conversations and malformed tool arguments", async () => {
  let requests = 0;
  const infer = createLocalOllamaInference({
    fetchImpl: async () => { requests += 1; return jsonResponse({ models: [{ name: "qwen3:4b" }] }); },
  });
  await assert.rejects(infer({ messages: [{ role: "user", content: "x".repeat(120_001) }] }), /conversation size limit/i);
  await assert.rejects(infer({ messages: [{ role: "assistant", content: null, tool_calls: [{ function: { name: "open_app", arguments: "{" } }] }] }), /invalid tool arguments/i);
  assert.equal(requests, 0);
});
