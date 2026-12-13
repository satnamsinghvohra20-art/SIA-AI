const test = require("node:test");
const assert = require("node:assert/strict");
const { MODEL_REGISTRY, getModelRegistryAvailability } = require("../server/modelRegistry");
const { CURATED_MODELS } = require("../server/modelsCatalog");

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
