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

  function updateNoiseFloor(noiseFloor, rms, elapsedMs) {
    const floor = Number.isFinite(noiseFloor) ? Math.max(0, noiseFloor) : 0.003;
    if (!Number.isFinite(rms) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= 600) return floor;
    // Learn only from frames already below the speech threshold. If speech
    // starts as soon as capture opens, don't turn that speech into "noise".
    if (rms >= getThreshold(floor)) return floor;
    return Math.min(0.015, floor * 0.85 + Math.max(0, rms) * 0.15);
  }

  function updateCaptureFrame(capture, rms, elapsedMs, now = Date.now()) {
    if (!capture || typeof capture !== "object") return null;
    if (isVoiceActive(rms, capture.noiseFloor)) {
      capture.voiceFrames = (Number.isFinite(capture.voiceFrames) ? capture.voiceFrames : 0) + 1;
      if (capture.voiceFrames >= 2) {
        capture.speechStarted = true;
        capture.lastVoiceAt = now;
      }
    } else {
      capture.voiceFrames = 0;
    }

    if (capture.speechStarted && now - capture.lastVoiceAt >= 2_000) return "silence";
    if (!capture.speechStarted && elapsedMs >= 20_000) return "no-speech";
    return null;
  }

  function parseWakeCommand(value) {
    const text = String(value || "").trim();
    const match = text.match(/^(?:(?:hey|hi|okay|ok)\s+)?(?:sia|see\s+ya|seeya|shia|sierra|सिया|voice(?:\s+text)?)(?=$|[\s,.:;!?—-])[\s,.:;!?—-]*(.*)$/i);
    return match ? match[1].trim() : null;
  }

  function stripWakePrefix(value) {
    const text = String(value || "").trim();
    const match = text.match(/^(?:(?:hey|hi|okay|ok)\s+)?(?:sia|see\s+ya|seeya|shia|sierra|सिया)(?=$|[\s,.:;!?—-])[\s,.:;!?—-]*(.*)$/i);
    return match ? match[1].trim() : text;
  }

  function canCaptureLiveInput({ active, muted, state } = {}) {
    return active === true && muted !== true && state === "LISTENING";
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

  const voiceActivity = Object.freeze({ getThreshold, isVoiceActive, updateNoiseFloor, updateCaptureFrame, parseWakeCommand, stripWakePrefix, canCaptureLiveInput, chooseWakeAlternative, parseLiveCommand });
  if (typeof module !== "undefined" && module.exports) module.exports = voiceActivity;
  else root.SiaVoiceActivity = voiceActivity;
})(typeof window !== "undefined" ? window : globalThis);
