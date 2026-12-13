const test = require("node:test");
const assert = require("node:assert/strict");
const { callOpenRouter, callOpenRouterWithTools, streamOpenRouterCompletion, getModelHealthReport } = require("../server/openrouterClient");

const primaryModel = "test-provider/primary-model";
const streamingPrimaryModel = "test-provider/streaming-model";

function mockProvider({ failPrimary, usage = { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, cost: 0.00012 } }) {
  const attempted = [];
  const bodies = [];
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalFreeOnly = process.env.SIA_FREE_ONLY;
  process.env.OPENROUTER_API_KEY = "test-only-openrouter-key";
  process.env.SIA_FREE_ONLY = "false";

  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/auth/key")) {
      return Response.json({ data: { is_free_tier: false, limit_remaining: 100 } });
    }

    const body = JSON.parse(options.body);
    bodies.push(body);
    attempted.push(body.model);
    if ((body.model === primaryModel || body.model === streamingPrimaryModel) && failPrimary) {
      return new Response(JSON.stringify({ error: { message: "temporary provider failure" } }), { status: 503 });
    }
    if (body.stream) {
      const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: "Provider response" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`;
      return new Response(chunk, { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ choices: [{ message: { content: "Provider response" } }], usage });
  };

  return {
    attempted,
    bodies,
    restore() {
      global.fetch = originalFetch;
      if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = originalKey;
      if (originalFreeOnly === undefined) delete process.env.SIA_FREE_ONLY;
      else process.env.SIA_FREE_ONLY = originalFreeOnly;
    },
  };
}

test("automatic routing tries another model when the primary provider fails", async () => {
  const provider = mockProvider({ failPrimary: true });
  try {
    const result = await callOpenRouter({
      model: primaryModel,
      messages: [{ role: "user", content: "hello" }],
      returnMetadata: true,
    });

    assert.equal(result.content, "Provider response");
    assert.equal(provider.attempted[0], primaryModel);
    assert.ok(provider.attempted.some((model) => model !== primaryModel));
    assert.notEqual(result.model, primaryModel);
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

test("streaming automatic routing fails over after a provider error", async () => {
  const provider = mockProvider({ failPrimary: true });
  try {
    const result = await streamOpenRouterCompletion({
      model: streamingPrimaryModel,
      messages: [{ role: "user", content: "hello" }],
      onChunk: () => {},
    });

    assert.equal(result.answer, "Provider response");
    assert.equal(provider.attempted[0], streamingPrimaryModel);
    assert.ok(provider.attempted.some((model) => model !== streamingPrimaryModel));
    assert.notEqual(result.model, streamingPrimaryModel);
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
    await assert.rejects(
      callOpenRouter({ model: "nvidia/nemotron-3-ultra-550b-a55b:free", messages: [{ role: "user", content: "Summarize a book" }] }),
      /Cloud AI models are unavailable and no local Ollama model is responding/,
    );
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
