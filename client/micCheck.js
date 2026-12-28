// Level check only. No recorder, speech recognizer, network or task dispatch.
(() => {
  const dialog = document.getElementById("mic-check-dialog");
  const source = document.getElementById("mic-check-source");
  const button = document.getElementById("mic-check-start");
  const result = document.getElementById("mic-check-result");
  const bar = document.getElementById("mic-check-bar");
  const route = document.getElementById("mic-check-route");
  let current = null;
  let listVersion = 0;

  function report(text, kind = "") {
    result.textContent = text;
    result.dataset.kind = kind;
  }

  async function listInputs() {
    const version = ++listVersion;
    const selected = SiaVoiceActivity.selectedMicrophone();
    const inputs = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []);
    if (!dialog.open || version !== listVersion) return;
    const choices = [new Option("Browser default", "")];
    for (const device of inputs || []) {
      if (device.kind !== "audioinput" || !device.deviceId || device.deviceId === "default") continue;
      choices.push(new Option(device.label || "Microphone " + choices.length, device.deviceId));
    }
    if (selected && !choices.some(option => option.value === selected)) {
      choices.push(new Option("Saved microphone · unavailable", selected));
    }
    source.replaceChildren(...choices);
    source.value = selected;
    route.hidden = !selected;
  }

  function finish(message, kind) {
    const check = current;
    current = null;
    if (check) {
      clearTimeout(check.deadline);
      clearInterval(check.meter);
      check.stream?.getTracks().forEach(track => track.stop());
      check.context?.close().catch(() => {});
    }
    source.disabled = false;
    bar.style.transform = "scaleX(0)";
    button.textContent = "Start check";
    if (message) report(message, kind);
  }

  async function start() {
    if (current) return finish("Check stopped. Microphone released.");
    if (activeVoiceCapture || isLiveModeActive || isSiaSpeaking()) {
      report("Finish the recording or playback and close SIA Live before testing.", "warning");
      return;
    }
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context || !navigator.mediaDevices?.getUserMedia) {
      report("Microphone testing needs a supported browser on a secure page.", "warning");
      return;
    }
    const check = current = {};
    source.disabled = true;
    button.textContent = "Stop check";
    report("Waiting for microphone permission…");
    try {
      check.context = new Context();
      check.deadline = setTimeout(() => {
        if (check === current) finish("Microphone access timed out. Check the site permission, then try again.", "warning");
      }, 30000);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: SiaVoiceActivity.recordingConstraints(SiaVoiceActivity.usesPcDictation()),
      });
      if (current !== check || !dialog.open) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      check.stream = stream;
      const [track] = stream.getAudioTracks();
      if (!track || track.readyState === "ended") throw new Error("Microphone unavailable. Choose another input.");
      track.addEventListener("ended", () => {
        if (current === check) finish("Microphone disconnected. Choose another input.", "warning");
      }, { once: true });
      await check.context.resume();
      if (current !== check) return;
      listInputs();
      const analyser = check.context.createAnalyser();
      analyser.fftSize = 2048;
      check.context.createMediaStreamSource(stream).connect(analyser);
      const frame = new Float32Array(analyser.fftSize);
      const activity = {};
      let peak = 0;
      let ticks = 0;
      let heard = false;
      report("Listening on " + (track.label || "the selected input") + ". Speak, then pause.");
      check.meter = setInterval(() => {
        if (current !== check) return;
        analyser.getFloatTimeDomainData(frame);
        let energy = 0;
        for (const sample of frame) energy += sample * sample;
        const level = Math.sqrt(energy / frame.length);
        peak = Math.max(peak, level);
        bar.style.transform = "scaleX(" + Math.min(1, Math.sqrt(level * 6)) + ")";
        const signal = SiaVoiceActivity.measureVoice(activity, level, Date.now(), 0.003);
        ticks = signal.active ? ticks + 1 : 0;
        if (signal.noiseOnly) heard = false;
        if (ticks >= 3) heard = true;
      }, 50);
      clearTimeout(check.deadline);
      check.deadline = setTimeout(() => {
        if (current !== check) return;
        if (!peak || track.muted) return finish("No signal. Check the mute switch or select another microphone.", "warning");
        const db = Math.round(20 * Math.log10(peak));
        const level = " Highest level " + db + " dBFS.";
        if (heard) finish("Sound detected." + level + " This check did not test transcription.", "signal");
        else finish((activity.ambient ? "Mostly steady background sound." : "Very little sound.") +
          level + " Try speaking closer or select another input.", "warning");
      }, 6000);
    } catch (error) {
      if (current === check) finish(voiceErrorMessage(error), "warning");
    }
  }

  document.getElementById("mic-check-btn").addEventListener("click", () => {
    if (dialog.open) return;
    dialog.showModal();
    report("Ready for a six-second check.");
    listInputs();
  });
  button.addEventListener("click", start);
  source.addEventListener("change", () => {
    if (current) return;
    SiaVoiceActivity.selectMicrophone(source.value);
    route.hidden = !source.value;
    report("Microphone selection saved for this browser. Start a check to test it.");
  });
  document.getElementById("mic-check-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => finish());
  document.addEventListener("visibilitychange", () => {
    if (current && document.hidden) finish("Check stopped when the page was hidden.");
  });
  window.addEventListener("pagehide", () => finish());
  navigator.mediaDevices?.addEventListener?.("devicechange", () => { if (dialog.open) listInputs(); });
})();
