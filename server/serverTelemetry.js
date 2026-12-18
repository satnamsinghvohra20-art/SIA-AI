const os = require("node:os");

function availableProcessorCount() {
  try {
    const count = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
    return Number.isInteger(count) && count > 0 ? count : 1;
  } catch (_) {
    return 1;
  }
}

function createProcessCpuSampler({
  cpuUsage = () => process.cpuUsage(),
  clock = () => process.hrtime.bigint(),
  processorCount = availableProcessorCount(),
  minSampleMs = 500,
  now = () => new Date(),
} = {}) {
  let previousUsage = cpuUsage();
  let previousAt = clock();
  let latest = {
    serverCpuPercent: null,
    serverCpuSampleMs: null,
    serverCpuMeasuredAt: null,
    serverCpuProcessorCount: processorCount,
    serverCpuScope: "node_process",
  };

  function sample() {
    const currentAt = clock();
    const elapsedNs = Number(currentAt - previousAt);
    const elapsedMs = elapsedNs / 1_000_000;
    if (!Number.isFinite(elapsedMs) || elapsedMs < minSampleMs) return latest;

    const currentUsage = cpuUsage();
    const userDelta = Number(currentUsage?.user) - Number(previousUsage?.user);
    const systemDelta = Number(currentUsage?.system) - Number(previousUsage?.system);
    previousAt = currentAt;
    previousUsage = currentUsage;

    const cpuTimeUs = userDelta + systemDelta;
    if (!Number.isFinite(cpuTimeUs) || cpuTimeUs < 0 || !Number.isFinite(processorCount) || processorCount < 1) {
      latest = {
        serverCpuPercent: null,
        serverCpuSampleMs: Math.round(elapsedMs),
        serverCpuMeasuredAt: now().toISOString(),
        serverCpuProcessorCount: processorCount,
        serverCpuScope: "node_process",
      };
      return latest;
    }

    const capacityUs = elapsedMs * 1000 * processorCount;
    const percent = (cpuTimeUs / capacityUs) * 100;
    latest = {
      serverCpuPercent: Number(percent.toFixed(1)),
      serverCpuSampleMs: Math.round(elapsedMs),
      serverCpuMeasuredAt: now().toISOString(),
      serverCpuProcessorCount: processorCount,
      serverCpuScope: "node_process",
    };
    return latest;
  }

  return { sample };
}

const processCpuSampler = createProcessCpuSampler();

function getServerCpuTelemetry() {
  return processCpuSampler.sample();
}

module.exports = { createProcessCpuSampler, getServerCpuTelemetry };
