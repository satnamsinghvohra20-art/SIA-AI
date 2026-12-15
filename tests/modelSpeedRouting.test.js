const test = require("node:test");
const assert = require("node:assert/strict");
const { matchBestModelFrom300 } = require("../server/modelsCatalog");
const { MODEL_REGISTRY } = require("../server/modelRegistry");

const FAST_FREE_MODEL = "nvidia/nemotron-3.5-lightning:free";
const REASONING_FREE_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";

test("routine free-tier chat prefers the lower-latency Lightning route", () => {
  const result = matchBestModelFrom300("What is photosynthesis?", { freeTierOnly: true });
  assert.equal(result.model, FAST_FREE_MODEL);
});

test("complex reasoning keeps the specialist reasoning model", () => {
  const result = matchBestModelFrom300(
    "Explain step by step from first principles why this distributed architecture fails under load",
    { freeTierOnly: true },
  );
  assert.equal(result.model, REASONING_FREE_MODEL);
});

test("fast chat categories use the fast free route", () => {
  assert.equal(MODEL_REGISTRY.fast_general.freeModel, FAST_FREE_MODEL);
  assert.equal(MODEL_REGISTRY.ultra_fast_chat.freeModel, FAST_FREE_MODEL);
});
