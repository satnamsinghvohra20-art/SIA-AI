const test = require("node:test");
const assert = require("node:assert/strict");
const { AmbientSentinel } = require("../server/ambientSentinel");

test("health telemetry reports an unmeasured model success rate as unknown", () => {
  const sentinel = new AmbientSentinel();
  const report = sentinel.auditSystemHealth();

  assert.equal(report.totalCalls, 0);
  assert.equal(report.completionRatePct, null);
});

test("sentinel briefings do not claim every subsystem is operational", () => {
  const sentinel = new AmbientSentinel();
  sentinel.latestTelemetry.audit = sentinel.auditSystemHealth();
  const briefing = sentinel.getBriefing().briefing;

  assert.match(briefing, /service health snapshot/);
  assert.match(briefing, /does not verify every feature/);
  assert.match(briefing, /not measured yet/);
  assert.doesNotMatch(briefing, /100% operational/);
});
