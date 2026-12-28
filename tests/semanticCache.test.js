const test = require("node:test");
const assert = require("node:assert/strict");
const { SemanticCache } = require("../server/semanticCache");

test("a cache hit cannot replay a device result, failed answer or a different calculation", () => {
  const cache = new SemanticCache();
  const options = { scope: "test" };
  for (const data of [
    { routing: { category: "device_control" } }, { taskId: "task" }, { steps: [{ action: "open_app" }] },
    { ok: false }, { awaitingConfirmation: true },
  ]) {
    cache.set("Launch Paint", { answer: "stale", ...data }, options);
    assert.equal(cache.get("Launch Paint", options), null);
  }
  cache.set("What is 5 + 2?", { answer: "7" }, options);
  assert.equal(cache.get("What is 5 - 2?", options), null);
  cache.set("What is the capital of India?", { answer: "New Delhi" }, options);
  assert.equal(cache.get("What is the capital of France?", options), null);
  cache.set("मेरा नाम क्या है?", { answer: "saved" }, options);
  assert.equal(cache.get("मेरा नाम क्या है?", options).answer, "saved");
  assert.equal(cache.get("तुम्हारा नाम क्या है?", options), null);
  cache.clearScope(options.scope);
  assert.equal(cache.get("What is 5 + 2?", options), null);
});

test("semantic cache skips answers that can change with live data", () => {
  const cache = new SemanticCache();
  const scope = "conversation-live-data";
  const changingQuestions = [
    "What is my next meeting?",
    "What messages did I get today?",
    "Find the latest price for this phone.",
    "What is in my inbox?",
    "What is on my screen right now?",
    "Hi Sia!",
    "hello",
  ];

  for (const question of changingQuestions) {
    cache.set(question, { answer: "stale answer" }, { scope });
    assert.equal(cache.get(question, { scope }), null, `${question} must not reuse a stale answer`);
  }
});

test("semantic cache retains stable personal preferences for fast recall", () => {
  const cache = new SemanticCache();
  const scope = "conversation-preferences";
  cache.set("What is my favorite movie?", { answer: "Jab We Met" }, { scope });
  assert.equal(cache.get("What is my favorite movie?", { scope })?.answer, "Jab We Met");
});
