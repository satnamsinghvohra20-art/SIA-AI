const test = require("node:test");
const assert = require("node:assert/strict");
const { classify } = require("../server/classifier");

test("writing and advice requests stay on the general assistant route", async () => {
  const result = await classify("Draft an email to my supplier about a late delivery");

  assert.equal(result.category, "default");
  assert.equal(result.method, "heuristic");
});

test("explicit device actions still enter device control", async () => {
  const result = await classify("Open Calculator for me");

  assert.equal(result.category, "device_control");
  assert.equal(result.method, "heuristic");
});

test("relative volume commands route to device control", async () => {
  for (const prompt of ["increase the volume by 10%", "lower volume by 5", "turn the volume down", "set the volume to 42%"]) {
    const result = await classify(prompt);
    assert.equal(result.category, "device_control", `${prompt} should route to device control`);
    assert.equal(result.method, "heuristic");
  }
});

test("routing matches whole keywords and keeps code generation separate from PC commands", async () => {
  const cases = [
    ["OCR this image", "vision_fast"],
    ["Summarize full codebase architecture", "long_context"],
    ["Write a PowerShell script", "coding_fast"],
    ["Run a PowerShell script", "device_control"],
    ["Analyze assumptions carefully", "deep_thinking"],
    ["Solve this arithmetic challenge", "fast_reasoning"],
    ["Find recent evidence about sleep", "research"],
    ["Translate this paragraph to French", "multilingual"],
    ["Tell a funny story", "witty_unfiltered"],
  ];

  for (const [prompt, expected] of cases) {
    const result = await classify(prompt);
    assert.equal(result.category, expected, `${prompt} should route to ${expected}`);
  }
});
