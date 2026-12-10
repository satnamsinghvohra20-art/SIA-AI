const test = require("node:test");
const assert = require("node:assert/strict");
const { classify } = require("../server/classifier");

test("writing and advice requests stay on the general assistant route", async () => {
  const result = await classify("Draft an email to my supplier about a late delivery");

  assert.equal(result.category, "default");
  assert.equal(result.method, "instant_zero_ms");
});

test("explicit device actions still enter device control", async () => {
  const result = await classify("Open Calculator for me");

  assert.equal(result.category, "device_control");
  assert.equal(result.method, "heuristic");
});
