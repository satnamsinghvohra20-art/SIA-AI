(function attachVoiceActivity(root) {
  function getThreshold(noiseFloor, options = {}) {
    const minimum = Number.isFinite(options.minimum) ? Math.max(0, options.minimum) : 0.003;
    const maximum = Number.isFinite(options.maximum) ? Math.max(minimum, options.maximum) : 0.03;
    const multiplier = Number.isFinite(options.multiplier) ? Math.max(0, options.multiplier) : 1.5;
    const floor = Number.isFinite(noiseFloor) ? Math.max(0, noiseFloor) : 0;
    return Math.min(maximum, Math.max(minimum, floor * multiplier));
  }

  function isVoiceActive(rms, noiseFloor, options = {}) {
    return Number.isFinite(rms) && rms >= getThreshold(noiseFloor, options);
  }

  const voiceActivity = Object.freeze({ getThreshold, isVoiceActive });
  if (typeof module !== "undefined" && module.exports) module.exports = voiceActivity;
  else root.SiaVoiceActivity = voiceActivity;
})(typeof window !== "undefined" ? window : globalThis);
