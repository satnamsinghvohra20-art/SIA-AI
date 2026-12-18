const test = require("node:test");
const assert = require("node:assert/strict");
const { MODEL_REGISTRY, getModelForCategory, getModelRegistryAvailability } = require("../server/modelRegistry");
const { CURATED_MODELS, buildModelCatalog, summarizeModelCatalog } = require("../server/modelsCatalog");

function currentRegistryIds() {
  return new Set(Object.values(MODEL_REGISTRY).flatMap((entry) => [entry.model, entry.freeModel]));
}

test("model registry availability reports current when every configured id is listed", () => {
  const report = getModelRegistryAvailability(currentRegistryIds(), "2026-12-14T00:00:00.000Z");
  assert.equal(report.status, "current");
  assert.equal(report.checkedAt, "2026-12-14T00:00:00.000Z");
  assert.ok(report.checkedModelCount > 0);
  assert.deepEqual(report.missing, []);
});

test("model registry availability names missing tier/category routes", () => {
  const ids = currentRegistryIds();
  ids.delete(MODEL_REGISTRY.creative.freeModel);
  const report = getModelRegistryAvailability(ids);
  assert.equal(report.status, "outdated");
  assert.ok(report.missing.some((entry) => entry.category === "creative" && entry.tier === "free"));
  assert.ok(report.missing.every((entry) => entry.model === MODEL_REGISTRY.creative.freeModel));
});

test("model registry availability stays unknown when the catalog could not be fetched", () => {
  assert.deepEqual(getModelRegistryAvailability(null), {
    status: "unknown",
    checkedAt: null,
    checkedModelCount: 0,
    missing: [],
  });
});

test("free routes that disappeared from OpenRouter are replaced", () => {
  const ids = currentRegistryIds();
  assert.ok(ids.has("google/gemma-4-31b-it:free"));
  assert.ok(![...ids].some((id) => id === "dots-studio/dots-3-note-preview:free" || id === "baidu/ernie-5.5-flash-preview:free"));
});

test("curated model catalog contains each model ID only once", () => {
  const ids = CURATED_MODELS.map((model) => model.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("live catalog metadata overrides stale curated model claims", () => {
  const [model] = buildModelCatalog([{
    id: "test-provider/sample-model",
    name: "Provider's current name",
    description: "Current provider description",
    context_length: 64_000,
    pricing: { prompt: "0.01", completion: "0.02" },
    supported_parameters: ["tools"],
    architecture: { modality: "text->text" },
  }], [{
    id: "test-provider/sample-model",
    name: "Stale marketing name",
    provider: "other",
    category: "coding",
    context: "2M",
    description: "Stale description",
    featured: true,
    isFree: true,
    supportsTools: false,
    supportsVision: true,
    supportsReasoning: true,
  }]);

  assert.equal(model.name, "Provider's current name");
  assert.equal(model.description, "Current provider description");
  assert.equal(model.context, "64k");
  assert.equal(model.isFree, false);
  assert.equal(model.supportsTools, true);
  assert.equal(model.supportsVision, false);
  assert.equal(model.supportsReasoning, false);
  assert.equal(model.category, "coding");
  assert.equal(model.featured, true);
  assert.equal(model.metadataSource, "openrouter");
});

test("models with no provider context length are not shown as 128k", () => {
  const [model] = buildModelCatalog([{
    id: "test-provider/contextless-model",
    name: "Contextless Model",
    pricing: { prompt: "0", completion: "0" },
  }], []);

  assert.equal(model.context, "Unknown");
  assert.equal(model.isFree, true);
});

test("catalog fallback marks curated metadata and avoids presenting guessed names or context as live facts", () => {
  const [model] = buildModelCatalog(null, [{
    id: "example/provider-model",
    name: "Guessed display name",
    provider: "other",
    category: "general",
    context: "1M",
    description: "Unverified context and capabilities",
  }]);

  assert.equal(model.name, "example/provider-model");
  assert.equal(model.context, "Unknown");
  assert.equal(model.description, "");
  assert.equal(model.metadataSource, "curated-fallback");
});

test("model catalog summary separates live provider models from SIA-only fallback choices", () => {
  const checkedAt = "2026-12-18T00:00:00.000Z";
  const summary = summarizeModelCatalog([
    { id: "provider/live-model", metadataSource: "openrouter" },
    { id: "provider/another-live-model", metadataSource: "openrouter" },
    { id: "openrouter/auto", metadataSource: "curated-fallback" },
  ], checkedAt);

  assert.deepEqual(summary, {
    total: 3,
    liveTotal: 2,
    curatedFallbackTotal: 1,
    catalogAvailable: true,
    catalogCheckedAt: checkedAt,
  });
  assert.equal(summarizeModelCatalog([{ metadataSource: "curated-fallback" }]).catalogAvailable, false);
});

test("category routing labels expose the exact selected model ID", () => {
  assert.equal(getModelForCategory("coding").label, MODEL_REGISTRY.coding.model);
  assert.equal(getModelForCategory("coding", { freeTier: true }).label, MODEL_REGISTRY.coding.freeModel);
});
