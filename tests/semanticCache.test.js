const test = require("node:test");
const assert = require("node:assert/strict");
const { SemanticCache } = require("../server/semanticCache");

test("semantic cache skips answers that can change with live data", () => {
  const cache = new SemanticCache();
  const scope = "conversation-live-data";
  const changingQuestions = [
    "What is my next meeting?",
    "What messages did I get today?",
    "Find the latest price for this phone.",
    "What is in my inbox?",
    "What is on my screen right now?",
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
