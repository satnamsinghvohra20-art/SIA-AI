const test = require("node:test");
const assert = require("node:assert/strict");
const { callOpenRouter, callOpenRouterWithTools, streamOpenRouterCompletion, getModelHealthReport, setSpendBudgetForTesting } = require("../server/openrouterClient");

const primaryModel = "test-provider/primary-model";
const streamingPrimaryModel = "test-provider/streaming-model";

test("provider timeouts cover partial chat and tool replies after headers without repeating a paid request", async t => {
  const provider = mockProvider({});
  const originalTimer = global.setTimeout;
  const attempts = [];
  const aborted = [];
  const safetyTimers = [];
  try {
    // Shorten only the two provider deadlines. Simulate the transport
    // delivering headers and partial JSON and then going silent.
    t.mock.method(global, "setTimeout", (fn, ms, ...args) =>
      originalTimer(fn, [12000, 15000].includes(ms) ? 40 : ms, ...args));
    global.fetch = async (url, options) => {
      if (String(url).endsWith("/auth/key")) return Response.json({ data: { is_free_tier: false, limit_remaining: 100 } });
      const kind = JSON.parse(options.body).tools ? "tool" : "chat";
      attempts.push(kind);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"choices":['));
          const safety = originalTimer(() => controller.error(new Error("response had no deadline")), 600);
          safetyTimers.push(safety);
          options.signal.addEventListener("abort", () => {
            clearTimeout(safety);
            aborted.push(kind);
            controller.error(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        },
      }));
    };
    const request = { model: primaryModel, messages: [{ role: "user", content: "test" }] };
    const outcomes = await Promise.allSettled([
      callOpenRouter({ ...request, strictModel: true }),
      callOpenRouterWithTools({ ...request, tools: [] }),
    ]);
    assert.deepEqual(attempts.sort(), ["chat", "tool"]);
    assert.deepEqual(aborted.sort(), ["chat", "tool"]);
    for (const outcome of outcomes) {
      assert.equal(outcome.status, "rejected");
      assert.equal(outcome.reason.code, "AI_PROVIDER_TIMEOUT");
      assert.equal(require("../server/chatErrors").getChatError(outcome.reason).status, 503);
    }
    assert.deepEqual(provider.settled, []);
    assert.deepEqual(provider.released, []);
  } finally {
    for (const timer of safetyTimers) clearTimeout(timer);
    provider.restore();
  }
});

function mockProvider({ failPrimary, failAll = false, providerStatus = 503, providerError = "temporary provider failure", finishReason = "stop", toolCalls, usage = { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, cost: 0.00012 } }) {
  const attempted = [];
  const bodies = [];
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalFreeOnly = process.env.SIA_FREE_ONLY;
  const settled = [];
  const released = [];
  const heldBudget = {
    async reserve() { return { day: "2026-12-13", amountUsd: 0.25 }; },
    async settle(reservation, cost) { settled.push({ reservation, cost }); return { settled: true }; },
    async release(reservation) { released.push(reservation); return true; },
    async getStatus() { return { configured: true, spentUsd: 0, reservedUsd: 0, remainingUsd: 0.25 }; },
  };
  process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
  process.env.SIA_FREE_ONLY = "false";
  setSpendBudgetForTesting(heldBudget);

  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/auth/key")) {
      return Response.json({ data: { is_free_tier: false, limit_remaining: 100 } });
    }

    const body = JSON.parse(options.body);
    bodies.push(body);
    attempted.push(body.model);
    if (failAll || ((body.model === primaryModel || body.model === streamingPrimaryModel) && failPrimary)) {
      return new Response(JSON.stringify({ error: { message: providerError } }), { status: providerStatus });
    }
    if (body.stream) {
      const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: "Provider response" } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }], usage })}\n\ndata: [DONE]\n\n`;
      return new Response(chunk, { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ choices: [{ message: { content: "Provider response", ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: finishReason }], usage });
  };

  return {
    attempted,
    bodies,
    settled,
    released,
    restore() {
      setSpendBudgetForTesting();
      global.fetch = originalFetch;
      if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = originalKey;
      if (originalFreeOnly === undefined) delete process.env.SIA_FREE_ONLY;
      else process.env.SIA_FREE_ONLY = originalFreeOnly;
    },
  };
}

test("incomplete provider answers and tool calls never return success or stream done", async () => {
  for (const [finishReason, code] of [["length", "AI_RESPONSE_TRUNCATED"], ["content_filter", "AI_RESPONSE_FILTERED"], ["error", "INCOMPLETE_STREAM"]]) {
    const provider = mockProvider({ finishReason, toolCalls: [{ id: "unfinished", type: "function", function: { name: "open_app", arguments: '{"app":"calculator"' } }] });
    try {
      await assert.rejects(callOpenRouter({ model: primaryModel, messages: [{ role: "user", content: "hello" }], strictModel: true, returnMetadata: true }), { code });
      await assert.rejects(callOpenRouterWithTools({ model: primaryModel, messages: [{ role: "user", content: "hello" }], tools: [] }), { code });
      const chunks = [];
      await assert.rejects(streamOpenRouterCompletion({ model: streamingPrimaryModel, messages: [{ role: "user", content: "hello" }], onChunk: chunk => chunks.push(chunk) }), { code });
      assert.ok(chunks.some(chunk => chunk.type === "token"), "exercise rejection after partial output");
      assert.ok(!chunks.some(chunk => chunk.type === "done"));
      assert.equal(provider.attempted.length, 3, "no duplicate paid requests or retry after streamed output");
      assert.equal(provider.settled.length, 2, "non-streaming usage is accounted even when the reply is incomplete");
      assert.equal(provider.released.length, 0);
    } finally { provider.restore(); }
  }
});

test("paid automatic routing makes no duplicate provider attempt after a request fails", async () => {
  const provider = mockProvider({ failPrimary: true, providerError: "private prompt text and token abc123" });
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      returnMetadata: true,
    }), /returned 503/);
    assert.deepEqual(provider.attempted, [primaryModel]);
    assert.equal(provider.released.length, 0, "a server failure may have reached inference, so keep its spend reservation");
    const health = getModelHealthReport();
    assert.doesNotMatch(JSON.stringify(health), /private prompt text|abc123/);
    assert.equal(health.models[primaryModel].lastError, "Upstream HTTP 503");
  } finally {
    provider.restore();
  }
});

test("definitive provider rejections release paid reservations for chat, tools, and streaming", async () => {
  const provider = mockProvider({ failAll: true, providerStatus: 400, providerError: "invalid request" });
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
    }), /returned 400/);
    await assert.rejects(callOpenRouterWithTools({
      model: primaryModel,
      messages: [{ role: "user", content: "use a tool" }],
      tools: [],
    }), /returned 400/);
    await assert.rejects(streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "hello" }],
      onChunk: () => {},
    }), /returned 400/);

    assert.equal(provider.attempted.length, 3);
    assert.equal(provider.released.length, 3);
    assert.equal(provider.settled.length, 0);
  } finally {
    provider.restore();
  }
});

test("OpenRouter usage is requested and aggregated for chat, tool, and streaming completions", async () => {
  const provider = mockProvider({ failPrimary: false });
  const before = getModelHealthReport().usage;
  try {
    const chat = await callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      strictModel: true,
      returnMetadata: true,
    });
    const tool = await callOpenRouterWithTools({
      model: primaryModel,
      messages: [{ role: "user", content: "use a tool" }],
      tools: [],
    });
    const stream = await streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "hello" }],
      strictModel: true,
      onChunk: () => {},
    });
    const after = getModelHealthReport().usage;

    assert.equal(chat.usage.cost, 0.00012);
    assert.equal(tool.usage.total_tokens, 7);
    assert.equal(stream.usage.cost, 0.00012);
    assert.equal(after.providerResponses - before.providerResponses, 3);
    assert.equal(after.reportedResponses - before.reportedResponses, 3);
    assert.equal(after.costReportedResponses - before.costReportedResponses, 3);
    assert.equal(after.totalTokens - before.totalTokens, 21);
    assert.ok(Math.abs((after.reportedCost - before.reportedCost) - 0.00036) < 1e-12);
    assert.ok(provider.bodies.every((body) => body.usage?.include === true));
    assert.ok(provider.bodies.every((body) => body.provider?.max_price?.prompt > 0 && body.provider?.max_price?.completion > 0));
    assert.equal(provider.settled.length, 3);
    assert.ok(provider.settled.every((entry) => entry.cost === 0.00012));
  } finally {
    provider.restore();
  }
});

test("missing provider cost is not counted as zero credits", async () => {
  const provider = mockProvider({
    failPrimary: false,
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: null },
  });
  const before = getModelHealthReport().usage;
  try {
    await callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      strictModel: true,
    });
    const after = getModelHealthReport().usage;
    assert.equal(after.reportedResponses - before.reportedResponses, 1);
    assert.equal(after.costReportedResponses, before.costReportedResponses);
    assert.equal(after.reportedCost, before.reportedCost);
    assert.equal(provider.settled.length, 1);
    assert.equal(provider.settled[0].cost, null, "unknown cost remains reserved instead of being released");
  } finally {
    provider.restore();
  }
});

test("paid routing fails closed before a completion when durable budget storage is unavailable", async () => {
  const provider = mockProvider({ failPrimary: false });
  setSpendBudgetForTesting({
    async reserve() { throw new Error("Paid model requests require a configured Neon database for the daily spend cap."); },
    async settle() {},
    async getStatus() { return { configured: false }; },
  });
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
    }), /require a configured Neon database/i);
    assert.equal(provider.attempted.length, 0);
  } finally {
    provider.restore();
  }
});

test("paid routing blocks multimodal payloads before contacting OpenRouter", async () => {
  const provider = mockProvider({ failPrimary: false });
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }],
    }), /Paid multimodal requests are disabled/i);
    assert.equal(provider.attempted.length, 0);
  } finally {
    provider.restore();
  }
});

test("free-only mode maps automatic paid routes to free models", async () => {
  const provider = mockProvider({ failPrimary: false });
  process.env.SIA_FREE_ONLY = "true";
  try {
    const result = await callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      returnMetadata: true,
    });
    await callOpenRouterWithTools({
      model: primaryModel,
      messages: [{ role: "user", content: "use a tool" }],
      tools: [],
    });
    await streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "stream" }],
      onChunk: () => {},
    });
    assert.equal(result.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
    assert.ok(provider.attempted.every((model) => model.endsWith(":free") || model === "openrouter/free"));
    assert.equal(provider.attempted.length, 3, "chat, tool, and streaming requests all use the free fallback route");
    assert.equal(getModelHealthReport().freeOnly, true);
  } finally {
    provider.restore();
  }
});

test("provider rate limits remain visible if the offline fallback cannot answer", async () => {
  const provider = mockProvider({ failAll: true, providerStatus: 429, providerError: "rate limited" });
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  process.env.SIA_FREE_ONLY = "true";
  localBrain.generateLocalFallback = async () => { throw new Error("offline fallback unavailable"); };
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "Do this task" }],
      returnMetadata: true,
    }), /returned 429/);
    assert.ok(provider.attempted.length > 0);
    assert.ok(provider.attempted.every((model) => model.endsWith(":free") || model === "openrouter/free"));
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    provider.restore();
  }
});

test("offline text fallback keeps conversation context and reports the actual provider label and elapsed time", async () => {
  const provider = mockProvider({ failAll: true, providerStatus: 503, providerError: "temporary provider failure" });
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  let fallbackInput;
  const saved = require("../server/memory/taskPlaybook").playbookMessage({ to_do: ["Confirm the release date."] });
  process.env.SIA_FREE_ONLY = "true";
  localBrain.generateLocalFallback = async (input) => {
    fallbackInput = input;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return {
      answer: "You said the launch is on April 22.",
      routing: { model: "ollama/local", modelLabel: "Ollama Local SLM (Offline)", latencyMs: 25 },
    };
  };
  try {
    const result = await callOpenRouter({
      model: primaryModel,
      returnMetadata: true,
      messages: [
        { role: "system", content: "Sia system prompt" },
        saved,
        { role: "user", content: "The launch is on April 22." },
        { role: "assistant", content: "I have noted the date." },
        { role: "user", content: "When is the launch?" },
      ],
    });

    assert.equal(fallbackInput.message, "When is the launch?");
    assert.deepEqual(fallbackInput.history, [
      saved,
      { role: "user", content: "The launch is on April 22." },
      { role: "assistant", content: "I have noted the date." },
    ]);
    assert.equal(result.model, "ollama/local");
    assert.equal(result.modelLabel, "Ollama Local SLM (Offline)");
    assert.ok(result.latencyMs >= 20);
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    provider.restore();
  }
});

test("offline text fallback refuses a multimodal turn instead of answering a fabricated greeting", async () => {
  const provider = mockProvider({ failAll: true, providerStatus: 503, providerError: "temporary provider failure" });
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  let fallbackCalled = false;
  process.env.SIA_FREE_ONLY = "true";
  localBrain.generateLocalFallback = async () => { fallbackCalled = true; return { answer: "Hello" }; };
  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      returnMetadata: true,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Describe this image." },
          { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        ],
      }],
    }), /cannot process image, audio, or other non-text attachments/i);
    assert.equal(fallbackCalled, false);
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    provider.restore();
  }
});

test("a provider stream must finish before SIA accepts its answer", async (t) => {
  const provider = mockProvider({ failPrimary: false });
  t.after(() => provider.restore());
  const mock = global.fetch;
  let body = "";
  global.fetch = async (url, options) => String(url).endsWith("/auth/key")
    ? mock(url, options)
    : new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  const chunks = [];
  const stream = () => streamOpenRouterCompletion({
    model: streamingPrimaryModel, strictModel: true, messages: [{ role: "user", content: "Hello" }],
    onChunk: chunk => chunks.push(chunk),
  });
  body = 'data: {"choices":[{"delta":{"content":"Partial response to a question"}}]}\n\n';
  await assert.rejects(stream(), { code: "INCOMPLETE_STREAM" });
  assert.ok(!chunks.some(c => c.done));
  body += 'data: {"error":{"message":"private error detail"}}\n\ndata: [DONE]\n\n';
  await assert.rejects(stream(), err => err.code === "INCOMPLETE_STREAM" && !err.message.includes("private error detail"));
  chunks.length = 0;
  body = 'data:{"choices":[{"delta":{"content":"<THI"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"NK>private</THINK>Finished."}}]}\r\n\r\ndata:[DONE]';
  const result = await stream();
  assert.equal(result.answer, "Finished.");
  assert.equal(chunks.filter(c => c.type === "token").map(c => c.content).join(""), "Finished.");
});

test("a reasoning-only response cannot become the chat answer", async (t) => {
  const provider = mockProvider({ failPrimary: false });
  t.after(() => provider.restore());
  const mock = global.fetch;
  let content = "<think>private thought</think>";
  global.fetch = async (url, options) => String(url).endsWith("/auth/key")
    ? mock(url, options)
    : Response.json({ choices: [{ message: { content } }] });
  const request = () => callOpenRouter({ model: "test-provider/private-reply", strictModel: true, messages: [{ role: "user", content: "Hello" }] });
  await assert.rejects(request(), /empty content/i);
  content = "Final reply. <think>unfinished private thought";
  assert.equal(await request(), "Final reply.");
});

test("failed streaming requests try each local inference endpoint at most once", async () => {
  const provider = mockProvider({ failAll: true });
  const localBrain = require("../server/localBrain");
  const original = localBrain.generateLocalFallback;
  const calls = [];
  process.env.SIA_FREE_ONLY = "true";
  localBrain.generateLocalFallback = async () => { calls.push("server"); throw new Error("server offline"); };
  try {
    await assert.rejects(streamOpenRouterCompletion({
      model: primaryModel,
      messages: [{ role: "user", content: "Write a short story" }],
      localFallback: async () => { calls.push("pc"); throw new Error("PC offline"); },
    }), /server offline/);
    assert.deepEqual(calls, ["pc", "server"]);
  } finally {
    localBrain.generateLocalFallback = original;
    provider.restore();
  }
});

test("chat streams a response from the paired local model after free providers fail", async () => {
  const provider = mockProvider({ failAll: true, providerStatus: 429, providerError: "rate limited" });
  process.env.SIA_FREE_ONLY = "true";
  const chunks = [];
  try {
    const result = await streamOpenRouterCompletion({
      model: primaryModel,
      messages: [{ role: "user", content: "Give me a short greeting" }],
      localFallback: async ({ messages }) => {
        assert.equal(messages[0].content, "Give me a short greeting");
        return { content: "Hello from your PC.", model: "ollama/qwen3:4b", latencyMs: 23 };
      },
      onChunk: (chunk) => chunks.push(chunk),
    });
    assert.equal(result.answer, "Hello from your PC.");
    assert.equal(result.model, "ollama/qwen3:4b");
    assert.equal(chunks.at(-1).type, "done");
    assert.ok(provider.attempted.length > 0);
    assert.ok(provider.attempted.every((model) => model.endsWith(":free") || model === "openrouter/free"));
  } finally {
    provider.restore();
  }
});

test("free-only mode blocks an explicitly selected paid model before a completion request", async () => {
  const provider = mockProvider({ failPrimary: false });
  process.env.SIA_FREE_ONLY = "true";
  try {
    await require("../server/openrouterClient").refreshAccountTier(true);
    await assert.rejects(
      callOpenRouter({
        model: primaryModel,
        messages: [{ role: "user", content: "hello" }],
        strictModel: true,
      }),
      /paid model is blocked because SIA is in free-only mode/i,
    );
    assert.equal(provider.attempted.length, 0);
  } finally {
    provider.restore();
  }
});

test("manual model override does not fail over or return a local-model answer", async () => {
  const provider = mockProvider({ failPrimary: true });
  try {
    await assert.rejects(
      callOpenRouter({
        model: primaryModel,
        messages: [{ role: "user", content: "hello" }],
        strictModel: true,
        returnMetadata: true,
      }),
      /returned 503/,
    );
    assert.ok(provider.attempted.length > 0);
    assert.ok(provider.attempted.every((model) => model === primaryModel));
  } finally {
    provider.restore();
  }
});

test("paid streaming routing makes no duplicate provider attempt after a provider error", async () => {
  const provider = mockProvider({ failPrimary: true });
  try {
    await assert.rejects(streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "hello" }],
      onChunk: () => {},
    }), /returned 503/);
    assert.deepEqual(provider.attempted, [streamingPrimaryModel]);
  } finally {
    provider.restore();
  }
});

test("manual model override stays exact in streaming mode", async () => {
  const provider = mockProvider({ failPrimary: true });
  try {
    await assert.rejects(
      streamOpenRouterCompletion({
        model: streamingPrimaryModel,
        messages: [{ role: "user", content: "hello" }],
        strictModel: true,
        onChunk: () => {},
      }),
      /returned 503/,
    );
    assert.ok(provider.attempted.length > 0);
    assert.ok(provider.attempted.every((model) => model === streamingPrimaryModel));
  } finally {
    provider.restore();
  }
});

test("paired local inference can answer when OpenRouter has no API key", async () => {
  const originalKey = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const chunks = [];
  try {
    const result = await require("../server/openrouterClient").streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "Say LOCAL_OK" }],
      localFallback: async () => ({ content: "LOCAL_OK", model: "ollama/qwen3:4b" }),
      onChunk: (chunk) => chunks.push(chunk),
    });
    assert.equal(result.answer, "LOCAL_OK");
    assert.equal(result.model, "ollama/qwen3:4b");
    assert.deepEqual(chunks.map((chunk) => chunk.type), ["token", "done"]);
  } finally {
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  }
});

test("automatic non-streaming chat uses local Ollama when no OpenRouter key is configured", async () => {
  const originalKey = process.env.OPENROUTER_API_KEY;
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  let request;
  delete process.env.OPENROUTER_API_KEY;
  localBrain.generateLocalFallback = async (input) => {
    request = input;
    return {
      answer: "LOCAL_CHAT_OK",
      routing: { model: "ollama/qwen3:4b", modelLabel: "Local Ollama · qwen3:4b" },
    };
  };

  try {
    const result = await callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "Say LOCAL_CHAT_OK" }],
      returnMetadata: true,
    });
    assert.equal(result.content, "LOCAL_CHAT_OK");
    assert.equal(result.model, "ollama/qwen3:4b");
    assert.equal(result.modelLabel, "Local Ollama · qwen3:4b");
    assert.deepEqual(request, { message: "Say LOCAL_CHAT_OK", history: [] });
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  }
});

test("automatic streaming chat uses local Ollama when no cloud key or companion fallback is present", async () => {
  const originalKey = process.env.OPENROUTER_API_KEY;
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  const chunks = [];
  delete process.env.OPENROUTER_API_KEY;
  localBrain.generateLocalFallback = async () => ({
    answer: "LOCAL_STREAM_OK",
    routing: { model: "ollama/qwen3:4b", modelLabel: "Local Ollama · qwen3:4b" },
  });

  try {
    const result = await streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "Say LOCAL_STREAM_OK" }],
      onChunk: (chunk) => chunks.push(chunk),
    });
    assert.equal(result.answer, "LOCAL_STREAM_OK");
    assert.equal(result.model, "ollama/qwen3:4b");
    assert.deepEqual(chunks.map((chunk) => chunk.type), ["token", "done"]);
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  }
});

test("manual model selection still does not silently switch to local Ollama without an API key", async () => {
  const originalKey = process.env.OPENROUTER_API_KEY;
  const localBrain = require("../server/localBrain");
  const originalFallback = localBrain.generateLocalFallback;
  let fallbackCalled = false;
  delete process.env.OPENROUTER_API_KEY;
  localBrain.generateLocalFallback = async () => { fallbackCalled = true; return { answer: "wrong fallback" }; };

  try {
    await assert.rejects(callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      strictModel: true,
    }), /Missing OPENROUTER_API_KEY/);
    assert.equal(fallbackCalled, false);
  } finally {
    localBrain.generateLocalFallback = originalFallback;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  }
});

test("automatic chat skips free providers after the daily quota is exhausted", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalOllamaPort = process.env.OLLAMA_PORT;
  let completionRequests = 0;
  let resetTier = false;
  process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
  process.env.OLLAMA_PORT = "1";
  global.fetch = async (url) => {
    if (String(url).endsWith("/auth/key")) {
      return Response.json({ data: resetTier
        ? { is_free_tier: false, limit_remaining: 100 }
        : { is_free_tier: true, limit_remaining: 0, free_model_daily_requests: { remaining: 0 } } });
    }
    completionRequests += 1;
    throw new Error("Chat completion should not be attempted after quota exhaustion");
  };

  try {
    await require("../server/openrouterClient").refreshAccountTier(true);
    const quotaExhausted = (error) => error.code === "FREE_DAILY_QUOTA_EXHAUSTED";
    await assert.rejects(callOpenRouter({
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      messages: [{ role: "user", content: "Summarize a book" }],
    }), quotaExhausted);
    await assert.rejects(callOpenRouterWithTools({
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      messages: [{ role: "user", content: "Open Calculator" }],
      tools: [],
    }), quotaExhausted);
    await assert.rejects(streamOpenRouterCompletion({
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      messages: [{ role: "user", content: "Reply briefly" }],
      onChunk: () => {},
    }), quotaExhausted);
    assert.equal(completionRequests, 0);
  } finally {
    resetTier = true;
    await require("../server/openrouterClient").refreshAccountTier(true);
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalOllamaPort === undefined) delete process.env.OLLAMA_PORT;
    else process.env.OLLAMA_PORT = originalOllamaPort;
  }
});

test("concurrent account-tier refreshes share a single provider lookup", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  let keyLookups = 0;
  process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
  global.fetch = async (url) => {
    if (String(url).endsWith("/auth/key")) {
      keyLookups += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({ data: { is_free_tier: false, limit_remaining: 100 } });
    }
    throw new Error("Unexpected provider request during account-tier refresh");
  };

  try {
    await Promise.all(Array.from({ length: 8 }, () => require("../server/openrouterClient").refreshAccountTier(true)));
    assert.equal(keyLookups, 1);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
  }
});

test("free-only startup does not wait for the first account-tier lookup", async () => {
  const modulePath = require.resolve("../server/openrouterClient");
  const priorModule = require.cache[modulePath];
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalFreeOnly = process.env.SIA_FREE_ONLY;
  let resolveLookup;
  let markLookupStarted;
  const lookupStarted = new Promise((resolve) => { markLookupStarted = resolve; });
  delete require.cache[modulePath];

  try {
    process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
    process.env.SIA_FREE_ONLY = "true";
    global.fetch = async (url) => {
      assert.ok(String(url).endsWith("/auth/key"));
      markLookupStarted();
      return new Promise((resolve) => { resolveLookup = resolve; });
    };
    const freshClient = require(modulePath);
    const startedAt = process.hrtime.bigint();
    const snapshot = await freshClient.refreshAccountTier();
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

    assert.ok(elapsedMs < 100, `cold free-only refresh waited ${elapsedMs}ms`);
    assert.equal(snapshot.isFreeTier, true);
    await lookupStarted;
    resolveLookup(Response.json({ data: {
      is_free_tier: true,
      limit_remaining: 0,
      free_model_daily_requests: { remaining: 0 },
    } }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(freshClient.getModelHealthReport().account.freeDailyRemaining, 0);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalFreeOnly === undefined) delete process.env.SIA_FREE_ONLY;
    else process.env.SIA_FREE_ONLY = originalFreeOnly;
    delete require.cache[modulePath];
    if (priorModule) require.cache[modulePath] = priorModule;
  }
});

test("free-only chat refreshes a stale tier snapshot in background but paid mode waits", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalFreeOnly = process.env.SIA_FREE_ONLY;
  const originalNow = Date.now;
  let lookups = 0;
  let freeRefreshStarted;
  let paidRefreshStarted;
  let releaseFreeRefresh;
  let releasePaidRefresh;
  const freeStarted = new Promise((resolve) => { freeRefreshStarted = resolve; });
  const paidStarted = new Promise((resolve) => { paidRefreshStarted = resolve; });

  process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
  process.env.SIA_FREE_ONLY = "true";
  global.fetch = async (url) => {
    if (!String(url).endsWith("/auth/key")) throw new Error("Unexpected provider request during account-tier refresh");
    lookups += 1;
    if (lookups === 1) return Response.json({ data: { is_free_tier: false, limit_remaining: 100 } });
    if (lookups === 2) {
      freeRefreshStarted();
      return new Promise((resolve) => { releaseFreeRefresh = resolve; });
    }
    paidRefreshStarted();
    return new Promise((resolve) => { releasePaidRefresh = resolve; });
  };

  try {
    await require("../server/openrouterClient").refreshAccountTier(true);
    const currentTime = originalNow();
    Date.now = () => currentTime + 2 * 60 * 1000 + 1;

    const startedAt = process.hrtime.bigint();
    const staleSnapshot = await require("../server/openrouterClient").refreshAccountTier();
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    assert.ok(elapsedMs < 100, `free-only request waited ${elapsedMs}ms for a background refresh`);
    assert.equal(staleSnapshot.isFreeTier, false);
    await freeStarted;

    releaseFreeRefresh(Response.json({ data: { is_free_tier: true, limit_remaining: 0 } }));
    const refreshedFreeState = await require("../server/openrouterClient").refreshAccountTier(true);
    assert.equal(refreshedFreeState.isFreeTier, true);

    process.env.SIA_FREE_ONLY = "false";
    Date.now = () => currentTime + 4 * 60 * 1000 + 2;
    let paidRefreshSettled = false;
    const paidRefresh = require("../server/openrouterClient").refreshAccountTier().then(() => { paidRefreshSettled = true; });
    await paidStarted;
    assert.equal(paidRefreshSettled, false, "paid mode must wait for the refreshed account state");
    releasePaidRefresh(Response.json({ data: { is_free_tier: false, limit_remaining: 100 } }));
    await paidRefresh;
    assert.equal(paidRefreshSettled, true);
  } finally {
    releaseFreeRefresh?.(Response.json({ data: { is_free_tier: true, limit_remaining: 0 } }));
    releasePaidRefresh?.(Response.json({ data: { is_free_tier: false, limit_remaining: 100 } }));
    Date.now = originalNow;
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalFreeOnly === undefined) delete process.env.SIA_FREE_ONLY;
    else process.env.SIA_FREE_ONLY = originalFreeOnly;
  }
});
