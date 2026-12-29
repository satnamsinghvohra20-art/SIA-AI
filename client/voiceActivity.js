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

  // A fixed startup floor can mistake a fan for never-ending speech.
  // Track a short band of *levels* only. Varying speech and single loud
  // frames cannot raise the threshold. A quieter room lowers it again.
  function measureVoice(state, rms, now, noiseFloor, options = {}) {
    const levels = state.levels ||= [];
    const base = getThreshold(noiseFloor, options);
    if (!Number.isFinite(rms) || rms < 0) return { active: false };
    if (levels.length && now - levels.at(-1).at > 300) levels.length = 0;
    levels.push({ at: now, rms });
    while (levels.length > 48 || now - levels[0].at > 850) levels.shift();
    const previous = state.ambient || 0;
    let noiseOnly = false;
    if (levels.length >= 7 && now - levels[0].at >= 650) {
      const low = Math.min(...levels.map(frame => frame.rms));
      const high = Math.max(...levels.map(frame => frame.rms));
      if (high < base) state.ambient = 0;
      else if (low > 0 && high <= low * 1.35 && high <= 0.08) {
        state.ambient = (high + low) / 2;
        // Retract an initial trigger made entirely of steady background
        // sound, but preserve speech that preceded a noisy pause.
        noiseOnly = !state.varied && (state.peak || 0) <= state.ambient * 1.45;
      }
    }
    const threshold = Math.max(base, (state.ambient || 0) * 1.45);
    const active = rms >= threshold;
    if (active) {
      if (previous && rms > previous * 1.45) state.varied = true;
      if (state.peak && (rms > state.peak * 1.6 || rms < state.peak * 0.65)) state.varied = true;
      state.peak = Math.max(rms, state.peak || 0);
    }
    return { active, noiseOnly };
  }

  function updateCaptureFrame(capture, rms, elapsedMs, now = Date.now()) {
    if (!capture || typeof capture !== "object") return null;
    const frame = measureVoice(capture.activity ||= {}, rms, now, capture.noiseFloor);
    if (frame.noiseOnly) capture.speechStarted = false;
    if (frame.active) {
      // Overlapping analyser windows can see a single click more than once.
      // Require sustained activity to start, then keep short final sounds.
      if (!capture.voiceFrames || now - capture.previousFrameAt > 300) {
        capture.voiceFrames = 0;
        capture.voiceOnset = now;
      }
      capture.previousFrameAt = now;
      capture.voiceFrames++;
      if (capture.speechStarted || (capture.voiceFrames >= 2 && now - capture.voiceOnset >= 65)) {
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

  let microphoneId = "";
  try { microphoneId = root.localStorage?.getItem("siaMicrophoneId") || ""; } catch (_) {}

  function selectedMicrophone() { return microphoneId; }
  function selectMicrophone(id) {
    microphoneId = String(id || "");
    try {
      if (microphoneId) root.localStorage?.setItem("siaMicrophoneId", microphoneId);
      else root.localStorage?.removeItem("siaMicrophoneId");
    } catch (_) {}
  }

  function recordingConstraints(pc) {
    // Keep echo cancellation. Windows scored the browser's gain- and
    // noise-processed recording much lower in the synthetic mic test.
    return { echoCancellation: true, noiseSuppression: !pc, autoGainControl: !pc,
      ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}) };
  }

  // Under load the recorder can have the opening words even if the page
  // couldn't poll the meter. Recheck the recording in this browser. Limit
  // recovery to one distinct phrase and strip the long idle tail.
  async function recoverPcPhrase(pcm, signal) {
    const samples = new DataView(await pcm.arrayBuffer());
    signal.throwIfAborted();
    const frameBytes = 400 * 2; // 25 ms at 16 kHz, signed 16-bit mono
    const capture = { noiseFloor: 0.003 };
    let first, last, activeFrames = 0;
    for (let offset = 0; offset + frameBytes <= samples.byteLength; offset += frameBytes) {
      let energy = 0;
      for (let i = offset; i < offset + frameBytes; i += 2) {
        energy += (samples.getInt16(i, true) / 32768) ** 2;
      }
      const time = offset / 32;
      updateCaptureFrame(capture, Math.sqrt(energy / 400), time, time);
      if (!capture.voiceFrames) continue;
      if (last !== undefined && time - last >= SPEECH_END_SILENCE_MS) return null;
      first ??= time;
      last = time;
      activeFrames++;
    }
    if (!capture.speechStarted || !capture.activity?.varied || activeFrames < 8 ||
        samples.byteLength / 32 - last < SPEECH_END_SILENCE_MS) return null;
    return pcm.slice(Math.max(0, first - 500) * 32, (last + 525) * 32, pcm.type);
  }

  async function checkPcSpeech(signal) {
    const response = await root.fetch("/api/voice/prepare-pc", {
      method: "POST", credentials: "same-origin", signal,
    });
    const data = await response.json().catch(() => ({}));
    signal.throwIfAborted();
    if (response.status === 401) {
      throw Object.assign(new Error("Sign in to SIA before using voice input."), { authRequired: true });
    }
    if (!response.ok || typeof data.connectionId !== "string" || !data.connectionId) {
      throw new Error(data.error || "Could not check Windows speech. Check your PC connection and try again.");
    }
    return data.connectionId;
  }

  // One empty readiness check per recording, only after speech begins.
  // An early rejection is observed immediately and reported at transcription.
  function startPcPreparation(capture) {
    if (!capture.pc || capture.pcReady) return;
    capture.transcription = new AbortController();
    capture.pcReady = checkPcSpeech(capture.transcription.signal)
      .then(connectionId => ({ connectionId }), error => ({ error }));
  }

  async function preparePcRecording(audio, controller, recoverMissedSpeech = false, pcReady = null) {
    const { signal } = controller;
    signal.throwIfAborted();
    const timeout = root.setTimeout(() => controller.abort(new Error(
      "Windows speech took too long to start. No task was submitted. Check your PC connection and try again."
    )), 105_000);
    try {
      const ready = async () => {
        if (!pcReady) return checkPcSpeech(signal);
        const result = await pcReady;
        if (result.error) throw result.error;
        return result.connectionId;
      };
      if (recoverMissedSpeech) {
        const pcm = await recoverPcPhrase(await encodePcAudio(audio, signal), signal);
        if (!pcm) throw new Error("SIA did not hear a complete phrase. Wait for Listening, then speak again.");
        const connectionId = await ready();
        signal.throwIfAborted();
        return { pcm, connectionId };
      }
      const [pcm, connectionId] = await Promise.all([encodePcAudio(audio, signal), ready()]);
      signal.throwIfAborted();
      return { pcm, connectionId };
    } catch (error) {
      if (!signal.aborted) controller.abort(error);
      throw signal.reason || error;
    } finally {
      root.clearTimeout(timeout);
    }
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

  const voiceActivity = Object.freeze({ usesPcDictation, recordingConstraints, selectedMicrophone, selectMicrophone, measureVoice, startPcPreparation, preparePcRecording, encodePcAudio, SPEECH_END_SILENCE_MS, getLiveSilenceEndMs, getThreshold, isVoiceActive, updateNoiseFloor, updateCaptureFrame, parseWakeCommand, stripWakePrefix, canCaptureLiveInput, getTranscriptionLanguageCode, chooseSpeechAlternative, combineTranscriptParts, isLikelySpeechEcho, releaseAudioResource, parseLiveCommand });
  if (typeof module !== "undefined" && module.exports) module.exports = voiceActivity;
  else root.SiaVoiceActivity = voiceActivity;
})(typeof window !== "undefined" ? window : globalThis);
