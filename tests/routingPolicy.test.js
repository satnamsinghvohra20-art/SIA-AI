const test = require("node:test");
const assert = require("node:assert/strict");
const { isAutomaticRoutingRequest } = require("../server/routingPolicy");

test("automatic routing and cache use allow empty and automatic category selections", () => {
  assert.equal(isAutomaticRoutingRequest(), true);
  assert.equal(isAutomaticRoutingRequest({}), true);
  assert.equal(isAutomaticRoutingRequest({ forceCategory: "auto" }), true);
  assert.equal(isAutomaticRoutingRequest({ forceCategory: "auto_300" }), true);
});

test("explicit model and category selections bypass automatic routing and cache", () => {
  assert.equal(isAutomaticRoutingRequest({ forceModel: "provider/model" }), false);
  assert.equal(isAutomaticRoutingRequest({ forceCategory: "coding" }), false);
  assert.equal(isAutomaticRoutingRequest({ forceModel: "provider/model", forceCategory: "auto" }), false);
});
