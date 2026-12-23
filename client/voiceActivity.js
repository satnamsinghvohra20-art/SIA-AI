(function attachVoiceActivity(root) {
  const SPEECH_END_SILENCE_MS = 2_200;

  function getLiveSilenceEndMs({ hasFinalTranscript = false, finalPauseMs = 1_200 } = {}) {
    if (!hasFinalTranscript) return SPEECH_END_SILENCE_MS;
    if (!Number.isFinite(finalPauseMs)) return SPEECH_END_SILENCE_MS;
    return Math.min(SPEECH_END_SILENCE_MS, Math.max(500, Math.floor(finalPauseMs)));
  }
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

  function updateNoiseFloor(noiseFloor, rms, elapsedMs, options = {}) {
    const floor = Number.isFinite(noiseFloor) ? Math.max(0, noiseFloor) : 0.003;
    if (!Number.isFinite(rms) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= 600) return floor;
    // Learn only from frames already below the speech threshold. If speech
    // starts as soon as capture opens, don't turn that speech into "noise".
    if (rms >= getThreshold(floor, options)) return floor;
    const adaptationRate = Number.isFinite(options.adaptationRate)
      ? Math.min(1, Math.max(0, options.adaptationRate))
      : 0.15;
    const maximumNoiseFloor = Number.isFinite(options.maximumNoiseFloor)
      ? Math.max(0, options.maximumNoiseFloor)
      : 0.015;
    return Math.min(maximumNoiseFloor, floor * (1 - adaptationRate) + Math.max(0, rms) * adaptationRate);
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

    if (capture.speechStarted && now - capture.lastVoiceAt >= SPEECH_END_SILENCE_MS) return "silence";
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

  function usesPcDictation() {
    return root.document?.getElementById("dictation-source")?.value === "pc";
  }

  function recordingConstraints(pc) {
    // Keep echo cancellation. Windows scored the browser's gain- and
    // noise-processed recording much lower in the synthetic mic test.
    return { echoCancellation: true, noiseSuppression: !pc, autoGainControl: !pc };
  }

  async function encodePcAudio(audio, signal) {
    const OfflineContext = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!OfflineContext) throw new Error("Your browser cannot prepare recordings for Windows dictation.");
    const decoder = new OfflineContext(1, 1, 16000);
    const data = await audio.arrayBuffer();
    signal.throwIfAborted();
    const decoded = await decoder.decodeAudioData(data);
    signal.throwIfAborted();
    if (decoded.sampleRate !== 16000 || !decoded.length || decoded.length > 200 * 16000 || !decoded.numberOfChannels) {
      throw new Error("This recording cannot be processed. Try a shorter request.");
    }
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel));
    const pcm = new DataView(new ArrayBuffer(decoded.length * 2));
    for (let index = 0; index < decoded.length; index++) {
      let sample = 0;
      for (const channel of channels) sample += channel[index];
      sample = Math.min(1, Math.max(-1, sample / channels.length));
      pcm.setInt16(index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
    return new Blob([pcm.buffer], { type: "application/octet-stream" });
  }

  function getTranscriptionLanguageCode(...locales) {
    const locale = locales
      .map((value) => String(value || "").trim())
      .find((value) => /^[a-z]{2}(?:[-_][a-z0-9]{2,8})*$/i.test(value));
    return locale ? locale.slice(0, 2).toLowerCase() : "";
  }

  function chooseSpeechAlternative(alternatives) {
    const candidates = Array.isArray(alternatives)
      ? alternatives.map((value) => {
        if (value && typeof value === "object") {
          return String(value.transcript || "").trim();
        }
        return String(value || "").trim();
      }).filter(Boolean)
      : [];
    // A name prefix is optional. When the browser returns "Sia" as one
    // alternative and the actual task as another, prefer the task-bearing
    // alternative so the user can speak directly.
    const actionable = candidates.filter((candidate) => {
      const command = parseLiveCommand(candidate);
      return typeof command === "string" && command.trim().length > 0;
    });
    const pool = actionable.length ? actionable : candidates;
    // SpeechRecognition normally orders alternatives by confidence; retain
    // that order after removing alternatives that contain only the name.
    return pool[0] || "";
  }

  function combineTranscriptParts(committed, finalized, interim) {
    const join = (...parts) => parts.map((part) => String(part || "").trim()).filter(Boolean).join(" ");
    const stable = join(committed, finalized);
    return Object.freeze({ committed: stable, current: join(stable, interim) });
  }

  function isLikelySpeechEcho(transcript, assistantReply) {
    const normalize = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const incoming = normalize(transcript);
    const reply = normalize(assistantReply);
    if (!incoming || !reply) return false;
    if (incoming.length >= 8 && reply.includes(incoming)) return true;
    const incomingWords = incoming.split(/\s+/).filter((word) => word.length > 2);
    if (incomingWords.length < 4) return false;
    const replyWords = new Set(reply.split(/\s+/).filter((word) => word.length > 2));
    const matches = incomingWords.filter((word) => replyWords.has(word)).length;
    return matches >= 4 && matches / incomingWords.length >= 0.8;
  }

  function releaseAudioResource(audio, objectUrl, urlApi = root.URL) {
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch (_) { }
    }
    if (objectUrl && typeof urlApi?.revokeObjectURL === "function") {
      try { urlApi.revokeObjectURL(objectUrl); } catch (_) { }
    }
  }

  function parseLiveCommand(value) {
    const text = String(value || "").trim();
    if (!text) return null;
    const wakeCommand = parseWakeCommand(text);
    if (wakeCommand !== null) return wakeCommand;
    return text;
  }

  const voiceActivity = Object.freeze({ usesPcDictation, recordingConstraints, encodePcAudio, SPEECH_END_SILENCE_MS, getLiveSilenceEndMs, getThreshold, isVoiceActive, updateNoiseFloor, updateCaptureFrame, parseWakeCommand, stripWakePrefix, canCaptureLiveInput, getTranscriptionLanguageCode, chooseSpeechAlternative, combineTranscriptParts, isLikelySpeechEcho, releaseAudioResource, parseLiveCommand });
  if (typeof module !== "undefined" && module.exports) module.exports = voiceActivity;
  else root.SiaVoiceActivity = voiceActivity;
})(typeof window !== "undefined" ? window : globalThis);
