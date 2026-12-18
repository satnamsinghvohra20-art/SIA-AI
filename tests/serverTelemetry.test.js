const test = require("node:test");
const assert = require("node:assert/strict");
const { createProcessCpuSampler } = require("../server/serverTelemetry");

test("server CPU is measured from process CPU time over the actual sample window", () => {
  let time = 0n;
  let usage = { user: 0, system: 0 };
  const sampler = createProcessCpuSampler({
    cpuUsage: () => ({ ...usage }),
    clock: () => time,
    processorCount: 2,
    minSampleMs: 500,
    now: () => new Date("2026-12-18T00:00:00.000Z"),
  });

  time = 400_000_000n;
  usage = { user: 200_000, system: 0 };
  assert.equal(sampler.sample().serverCpuPercent, null, "short intervals are not presented as a fresh CPU rate");

  time = 1_400_000_000n;
  usage = { user: 1_120_000, system: 280_000 };
  const report = sampler.sample();
  assert.equal(report.serverCpuPercent, 50);
  assert.equal(report.serverCpuSampleMs, 1400);
  assert.equal(report.serverCpuMeasuredAt, "2026-12-18T00:00:00.000Z");
  assert.equal(report.serverCpuProcessorCount, 2);
  assert.equal(report.serverCpuScope, "node_process");
});

test("server CPU sampler discards invalid or reset counters rather than inventing a percentage", () => {
  let time = 0n;
  let usage = { user: 50, system: 10 };
  const sampler = createProcessCpuSampler({
    cpuUsage: () => ({ ...usage }),
    clock: () => time,
    processorCount: 1,
    now: () => new Date("2026-12-18T00:00:00.000Z"),
  });

  time = 1_000_000_000n;
  usage = { user: 1, system: 1 };
  const report = sampler.sample();
  assert.equal(report.serverCpuPercent, null);
  assert.equal(report.serverCpuScope, "node_process");
});
