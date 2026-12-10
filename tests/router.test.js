const test = require("node:test");
const assert = require("node:assert/strict");

const classifier = require("../server/classifier");
const registry = require("../server/modelRegistry");
const openrouter = require("../server/openrouterClient");
const consensus = require("../server/consensusEngine");
const identity = require("../server/siaIdentity");
const catalog = require("../server/modelsCatalog");
const routerPath = require.resolve("../server/router");

const original = {
  classify: classifier.classify,
  getModelForCategory: registry.getModelForCategory,
  refreshAccountTier: openrouter.refreshAccountTier,
  isFreeTierAccount: openrouter.isFreeTierAccount,
  callOpenRouter: openrouter.callOpenRouter,
  runSuperBlend: consensus.runSuperBlend,
  systemPrompt: identity.systemPrompt,
  getModelByIdSync: catalog.getModelByIdSync,
  matchBestModelFrom300: catalog.matchBestModelFrom300,
};

function setupRouter(overrides = {}) {
  Object.assign(classifier, { classify: async () => ({ category: "default", method: "test" }), ...overrides.classifier });
  Object.assign(registry, { getModelForCategory: () => ({ model: "test/category-model", label: "Test category", why: "test route" }), ...overrides.registry });
  Object.assign(openrouter, {
    refreshAccountTier: async () => ({}),
    isFreeTierAccount: () => true,
    callOpenRouter: async () => ({ content: "Test answer", model: "test/provider-model", latencyMs: 2 }),
    ...overrides.openrouter,
  });
  Object.assign(consensus, { runSuperBlend: async () => ({ masterAnswer: "Blended", synthesisModel: "test/synthesis", consensusCount: 3, totalLatencyMs: 9, perspectives: [] }), ...overrides.consensus });
  Object.assign(identity, { systemPrompt: () => "Test SIA identity", ...overrides.identity });
  Object.assign(catalog, {
    getModelByIdSync: () => null,
    matchBestModelFrom300: () => ({ model: "test/matched-model", modelLabel: "Matched model", category: "general", why: "test match" }),
    ...overrides.catalog,
  });
  delete require.cache[routerPath];
  return require(routerPath);
}

function restoreRouterDeps() {
  Object.assign(classifier, { classify: original.classify });
  Object.assign(registry, { getModelForCategory: original.getModelForCategory });
  Object.assign(openrouter, {
    refreshAccountTier: original.refreshAccountTier,
    isFreeTierAccount: original.isFreeTierAccount,
    callOpenRouter: original.callOpenRouter,
  });
  Object.assign(consensus, { runSuperBlend: original.runSuperBlend });
  Object.assign(identity, { systemPrompt: original.systemPrompt });
  Object.assign(catalog, {
    getModelByIdSync: original.getModelByIdSync,
    matchBestModelFrom300: original.matchBestModelFrom300,
  });
  delete require.cache[routerPath];
}

test("router supports category routing and includes identity and history", async (t) => {
  t.after(restoreRouterDeps);
  const calls = [];
  const { route } = setupRouter({
    openrouter: { callOpenRouter: async (args) => { calls.push(args); return { content: "Category answer", model: args.model, latencyMs: 4 }; } },
    registry: { getModelForCategory: () => ({ model: "test/reasoning", label: "Reasoning", why: "complex task" }) },
  });
  const result = await route({ message: "Explain this", history: [{ role: "assistant", content: "Earlier turn" }], forceCategory: "reasoning" });
  assert.equal(result.answer, "Category answer");
  assert.equal(result.routing.category, "reasoning");
  assert.equal(calls[0].model, "test/reasoning");
  assert.equal(calls[0].messages[0].content, "Test SIA identity");
  assert.equal(calls[0].messages[1].content, "Earlier turn");
  assert.equal(calls[0].messages[2].content, "Explain this");
});

test("router keeps a manual model selection strict", async (t) => {
  t.after(restoreRouterDeps);
  const calls = [];
  const { route } = setupRouter({
    openrouter: { callOpenRouter: async (args) => { calls.push(args); return { content: "Manual answer", model: args.model, latencyMs: 1 }; } },
    catalog: { getModelByIdSync: () => ({ name: "Chosen model", category: "writing" }) },
  });
  const result = await route({ message: "Write this", forceModel: "test/manual-model" });
  assert.equal(result.routing.classifiedBy, "user_override");
  assert.equal(result.routing.category, "writing");
  assert.equal(calls[0].strictModel, true);
  assert.equal(calls[0].model, "test/manual-model");
});

test("router sends classified device-control intent to its specialist model", async (t) => {
  t.after(restoreRouterDeps);
  const calls = [];
  const { route } = setupRouter({
    classifier: { classify: async () => ({ category: "device_control", method: "test-heuristic" }) },
    registry: { getModelForCategory: () => ({ model: "test/device-agent", label: "Device agent", why: "device action" }) },
    openrouter: { callOpenRouter: async (args) => { calls.push(args); return { content: "Action plan", model: args.model, latencyMs: 1 }; } },
  });
  const result = await route({ message: "Open the browser" });
  assert.equal(result.routing.category, "device_control");
  assert.equal(result.routing.classifiedBy, "test-heuristic");
  assert.equal(calls[0].model, "test/device-agent");
});

test("router matches ordinary prompts to the catalog", async (t) => {
  t.after(restoreRouterDeps);
  const { route } = setupRouter({
    catalog: { matchBestModelFrom300: () => ({ model: "test/catalog-choice", modelLabel: "Catalog choice", category: "general", why: "best test match" }) },
  });
  const result = await route({ message: "Give me an idea" });
  assert.equal(result.routing.model, "test/provider-model");
  assert.equal(result.routing.modelLabel, "Catalog choice");
  assert.equal(result.routing.why, "best test match");
});

test("router returns the multi-model synthesis when Super Blend is requested", async (t) => {
  t.after(restoreRouterDeps);
  const { route } = setupRouter({
    consensus: { runSuperBlend: async () => ({ masterAnswer: "Blended answer", synthesisModel: "test/synthesis", consensusCount: 3, totalLatencyMs: 7, perspectives: [{ model: "test/a" }] }) },
  });
  const result = await route({ message: "Compare these", forceCategory: "super_blend" });
  assert.equal(result.answer, "Blended answer");
  assert.equal(result.routing.category, "super_blend");
  assert.equal(result.perspectives.length, 1);
});
