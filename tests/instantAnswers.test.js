const test = require("node:test");
const assert = require("node:assert/strict");
const { instantAnswer } = require("../server/instantAnswers");
const { SemanticCache } = require("../server/semanticCache");

const followup = "What was the result of the subtraction in my previous request? Answer with just the number.";
const turns = (request, answer) => ({ history: () => [
  { role: "user", content: request }, { role: "assistant", content: answer },
] });

test("short calculations and spoken phrasing do not need a model or history scan", () => {
  const history = () => assert.fail("unnecessary history lookup");
  for (const [input, expected] of [
    ["Hey Sia, please calculate 217 minus 83.", "134"], ["Tell me what 37 plus 5 equals", "42"],
    ["What’s 128 times 9?", "1152"], ["999999999999 * 999999999999", "999999999998000000000001"],
    ["What is 5 divided by 0?", "Division by zero is undefined."],
    ["82 − 19", "63"], ["Sia, 6 × 8", "48"],
  ]) assert.equal(instantAnswer(input, { history })?.answer, expected, input);
  assert.match(instantAnswer("Hello Sia").answer, /Sia/);
  assert.match(instantAnswer("What time is it?", { timeZone: "Asia/Kolkata" }).answer, /Asia\/Kolkata/);
  assert.match(instantAnswer("Today's date", { timeZone: "invalid" }).answer, /UTC/);
});

test("recall checks the recorded result in the immediately preceding completed turn", () => {
  const request = "Get system info then calculate 217 minus 83";
  const answer = "1. Test PC\n\n2. 134\n\nCompleted 2 of 2 steps.";
  assert.equal(instantAnswer(followup, turns(request, answer)).answer, "134");
  assert.equal(instantAnswer(followup, turns("What is 82 minus 19?", "63")).answer, "63");
  assert.equal(instantAnswer(followup, turns(request, answer.replace("134","999"))), null);
  assert.equal(instantAnswer(followup, turns(request, answer.replace("2 of 2", "1 of 2"))), null);
  assert.equal(instantAnswer(followup, turns("1 + 2", "3")), null);
  assert.equal(instantAnswer(followup, turns("copy 82 minus 19", "63")), null);
  assert.equal(instantAnswer(followup), null);
  const cache = new SemanticCache();
  cache.set(followup, { answer: "old" }, { scope: "a" });
  assert.equal(cache.get(followup, { scope: "a" }), null);
});

test("partial, device, message and explanation requests use normal routing", () => {
  for (const input of [
    "Send WhatsApp to Alex saying 4 plus 5", "Open Calculator and calculate 2 + 3",
    "How do I calculate 2 + 3?", "what time is it in Tokyo", "What's 3 + 4 times 5?",
    "2+2; open a tab", "Who are you?", "Hello, who wrote that?", "The date is Friday",
    "help", "Explain the last answer", "time 5", "what was the result of that match?",
  ]) assert.equal(instantAnswer(input), null, input);
});
