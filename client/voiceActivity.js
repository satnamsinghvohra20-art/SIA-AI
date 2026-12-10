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

  function parseWakeCommand(value) {
    const text = String(value || "").trim();
    const match = text.match(/^(?:(?:hey|hi|okay|ok)\s+)?(?:sia|see\s+ya|seeya|shia|sierra|सिया|voice(?:\s+text)?)(?=$|[\s,.:;!?—-])[\s,.:;!?—-]*(.*)$/i);
    return match ? match[1].trim() : null;
  }

  function chooseWakeAlternative(alternatives) {
    const candidates = Array.isArray(alternatives)
      ? alternatives.map((value) => String(value || "").trim()).filter(Boolean)
      : [];
    return candidates.find((candidate) => parseWakeCommand(candidate) !== null) || candidates[0] || "";
  }

  function parseLiveCommand(value, followUpActive = false) {
    const text = String(value || "").trim();
    if (!text) return null;
    const wakeCommand = parseWakeCommand(text);
    if (wakeCommand !== null) return wakeCommand;
    return followUpActive ? text : null;
  }

  const voiceActivity = Object.freeze({ getThreshold, isVoiceActive, parseWakeCommand, chooseWakeAlternative, parseLiveCommand });
  if (typeof module !== "undefined" && module.exports) module.exports = voiceActivity;
  else root.SiaVoiceActivity = voiceActivity;
})(typeof window !== "undefined" ? window : globalThis);
