const test = require("node:test");
const assert = require("node:assert/strict");
const openrouter = require("../server/openrouterClient");
const identity = require("../server/siaIdentity");
const enginePath = require.resolve("../server/consensusEngine");

const original = {
  callOpenRouter: openrouter.callOpenRouter,
  isFreeTierAccount: openrouter.isFreeTierAccount,
  refreshAccountTier: openrouter.refreshAccountTier,
  systemPrompt: identity.systemPrompt,
};

function restore() {
  openrouter.callOpenRouter = original.callOpenRouter;
  openrouter.isFreeTierAccount = original.isFreeTierAccount;
  openrouter.refreshAccountTier = original.refreshAccountTier;
  identity.systemPrompt = original.systemPrompt;
  delete require.cache[enginePath];
}

function setup({ freeTier = true, respond } = {}) {
  const calls = [];
  openrouter.isFreeTierAccount = () => freeTier;
  openrouter.refreshAccountTier = async () => ({ checked: true });
  openrouter.callOpenRouter = async (options) => {
    calls.push(options);
    if (respond) return respond(options, calls.length);
    return { content: `answer from ${options.model}`, model: options.model, latencyMs: 1 };
  };
  identity.systemPrompt = () => "Sia identity for tests";
  delete require.cache[enginePath];
  return { engine: require(enginePath), calls };
}

test("consensus runs specialists concurrently and synthesizes their perspectives", async (t) => {
  t.after(restore);
  const progress = [];
  const { engine, calls } = setup();
  const saved = require("../server/memory/taskPlaybook").playbookMessage({ to_ask: ["Ask about the guest list."] });
  const result = await engine.runCouncilConsensus({
    message: "Plan a safe migration",
    history: [saved, ...Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `turn ${i}` }))],
    onProgress: (update) => progress.push(update.status),
  });
  assert.equal(result.consensusCount, 3);
  assert.match(result.masterAnswer, /answer from nvidia\/nemotron-3-ultra/);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].messages.filter((message) => message.role !== "system").length, 5);
  assert.equal(calls[0].messages.at(-1).content, "Plan a safe migration");
  assert.ok(calls[3].messages[0].content.startsWith("Sia identity for tests"));
  assert.match(calls[3].messages[0].content, /attached files as source material/);
  for (const { messages } of calls) {
    assert.deepEqual(messages.filter(m => m.content.includes("Ask about the guest list.")), [saved]);
  }
  assert.ok(progress.includes("dispatching"));
  assert.ok(progress.includes("synthesizing"));
});

test("consensus uses the one successful specialist without another synthesis request", async (t) => {
  t.after(restore);
  const privateProviderError = "upstream response included private prompt text";
  const { engine, calls } = setup({
    respond: async (options) => {
      if (options.model.includes("lightning") || options.model.includes("gemma-4")) throw new Error(privateProviderError);
      return { content: "single reliable answer", model: options.model };
    },
  });
  const result = await engine.runCouncilConsensus({ message: "Answer a question" });
  assert.equal(result.consensusCount, 1);
  assert.equal(result.masterAnswer, "single reliable answer");
  assert.equal(calls.length, 3);
  const failedSpecialists = result.perspectives.filter((perspective) => !perspective.success);
  assert.ok(failedSpecialists.length > 0);
  assert.ok(failedSpecialists.every((perspective) => perspective.error === "This specialist is temporarily unavailable."));
  assert.doesNotMatch(JSON.stringify(failedSpecialists), /private prompt text/);
});

test("a failed synthesis only returns separate answers on a temporary provider failure", async t => {
  t.after(restore);
  for (const code of ["AI_PROVIDER_TIMEOUT", "AI_RESPONSE_FILTERED", "UNKNOWN_FAILURE"]) {
    const { engine, calls } = setup({ respond: async (options, index) => {
      if (index === 3) throw Object.assign(new Error("private response text"), { code });
      return { content: "Specialist answer " + index, model: options.model };
    } });
    const run = engine.runSuperBlend({ message: "Review this note" });
    if (code === "AI_PROVIDER_TIMEOUT") {
      const result = await run;
      assert.equal(result.synthesisModel, null);
      assert.match(result.masterAnswer, /Specialist answer 1[\s\S]*Specialist answer 2/);
      assert.doesNotMatch(result.masterAnswer, /private response text/);
    } else {
      await assert.rejects(run, { code });
    }
    assert.equal(calls.length, 3);
  }
});

test("consensus fails clearly when every specialist is unavailable", async (t) => {
  t.after(restore);
  const { engine } = setup({ respond: async () => { throw new Error("mock provider unavailable"); } });
  await assert.rejects(engine.runCouncilConsensus({ message: "Answer a question" }), /All council models failed/);
});

test("fallback replies show returned model IDs and do not count shared models as distinct", async t => {
  t.after(restore);
  const { engine, calls } = setup({ respond: async () => ({
    content: "A supported answer", model: "openrouter/free",
  }) });
  const result = await engine.runCouncilConsensus({ message: "Review these options" });
  assert.equal(result.consensusCount, 1);
  assert.equal(result.perspectiveCount, 3);
  assert.deepEqual(result.reportedModels, ["openrouter/free"]);
  assert.ok(result.perspectives.every(p => p.label === "openrouter/free" && p.requestedModel));
  assert.match(calls.at(-1).messages.at(-1).content, /3 specialist requests.*1 reported model identifiers/);
  assert.match(calls.at(-1).messages.at(-1).content, /does not establish an independent/);
});

test("Council includes document and spreadsheet sources in every specialist and final synthesis", async (t) => {
  t.after(restore);
  const { engine, calls } = setup();
  const files = [
    { kind: "document", name: "meeting.txt", rawText: "Delivery deadline: 24 December. Owner: Meera." },
    { kind: "tabular", name: "sales.csv", rawText: "item,amount\nA,125\nB,75", summary: "Two sales rows" },
  ];
  await engine.runCouncilConsensus({ message: "Prepare a business brief", files });
  assert.equal(calls.length, 4);
  for (const call of calls) {
    const content = call.messages.at(-1).content;
    assert.match(content, /Delivery deadline: 24 December/);
    assert.match(content, /item,amount\nA,125\nB,75/);
  }
});

test("Council and Super-Blend preserve image payloads, including file-only requests", async (t) => {
  t.after(restore);
  const { engine, calls } = setup();
  const files = [{ kind: "image", name: "chart.png", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=" }];
  for (const method of ["runCouncilConsensus", "runSuperBlend"]) {
    calls.length = 0;
    await engine[method]({ message: "", files });
    assert.ok(calls.length >= 3);
    for (const call of calls) {
      const content = call.messages.at(-1).content;
      assert.ok(Array.isArray(content));
      assert.equal(content.find(part => part.type === "image_url").image_url.url, files[0].dataUrl);
      assert.ok(content[0].text.trim());
    }
  }
});

test("Council rejects invalid attachments before contacting any model", async (t) => {
  t.after(restore);
  const { engine, calls } = setup();
  await assert.rejects(engine.runCouncilConsensus({
    message: "Read this", files: [{ kind: "document", name: "broken.txt" }],
  }), /invalid or oversized text/i);
  assert.equal(calls.length, 0);
});

test("free Super-Blend coding requests use distinct models", async (t) => {
  t.after(restore);
  const { engine, calls } = setup({ freeTier: true });
  const result = await engine.runSuperBlend({ message: "Debug this JavaScript function" });
  const specialistIds = calls.slice(0, 2).map((call) => call.model);
  assert.equal(new Set(specialistIds).size, 2);
  assert.deepEqual(specialistIds, ["nvidia/nemotron-3-ultra-550b-a55b:free", "nvidia/nemotron-3.5-lightning:free"]);
  assert.equal(result.consensusCount, 2);
});

test("free Super-Blend non-code requests select a separate verifier", async (t) => {
  t.after(restore);
  const { engine, calls } = setup({ freeTier: true });
  await engine.runSuperBlend({ message: "Compare these ideas" });
  assert.notEqual(calls[0].model, calls[1].model);
  assert.match(calls[1].model, /nano-omni/);
});

test("paid council configuration selects paid specialists without calling them", (t) => {
  t.after(restore);
  const { engine } = setup({ freeTier: false });
  const config = engine.getCouncilConfig();
  assert.equal(config.freeTier, false);
  assert.equal(config.models.length, 3);
  assert.equal(config.synthesisModel, "openai/gpt-6.1-terra");
  assert.ok(config.models.every((model) => !model.id.endsWith(":free")));
});
