"use strict";

window.setupVoiceChat = function setupVoiceChat(send) {
  const panel = document.getElementById("voice-panel"), start = document.getElementById("voice-start"), auto = document.getElementById("voice-auto");
  const lang = document.getElementById("voice-lang"), keyboard = document.getElementById("voice-keyboard"), draft = document.getElementById("voice-draft");
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const canSpeak = Boolean(synth && window.SpeechSynthesisUtterance);
  let generation = 0, recognition, utterance, timer;
  const valid = id => id === generation && panel.open && !document.hidden;

  function state(name, message) {
    panel.dataset.phase = name;
    document.getElementById("voice-state").textContent = message;
    start.textContent = { ready:"Start talking", listening:"Pause", waiting:"Thinking…", speaking:"Stop audio" }[name];
    start.disabled = name === "waiting";
    lang.disabled = name !== "ready";
    auto.disabled = !canSpeak || !Recognition || !keyboard.hidden;
    draft.disabled = keyboard.querySelector("button").disabled = name !== "ready";
  }
  function display(text) {
    document.getElementById("voice-text").hidden = !text;
    document.getElementById("voice-text").textContent = text;
    document.getElementById("voice-text").scrollTop = 0;
  }
  function stop() {
    generation++;
    clearTimeout(timer);
    const mic = recognition;
    recognition = null;
    if (mic) { try { mic.abort(); } catch {} }
    if (utterance) {
      utterance = null;
      synth.cancel();
    }
  }
  function fallback(message) {
    stop();
    auto.checked = false;
    keyboard.hidden = false;
    start.hidden = !Recognition;
    state("ready", message);
  }
  function speak(text, id) {
    if (!canSpeak) return state("ready", "Audio playback unavailable. Read the reply below.");
    state("speaking", "Sia is speaking");
    const chunks = text.match(/[\s\S]{1,180}(?:\s|$)|[\s\S]{1,180}/g) || [];
    function next() {
      if (!valid(id)) return;
      clearTimeout(timer);
      if (!chunks.length) {
        utterance = null;
        state("ready", "Reply finished");
        if (auto.checked && !auto.disabled) {
          timer = setTimeout(() => {
            if (valid(id) && auto.checked) listen();
          }, 450);
        }
        return;
      }
      const part = new SpeechSynthesisUtterance(chunks.shift());
      utterance = part;
      part.lang = lang.value;
      part.onend = () => { if (utterance === part) next(); };
      part.onerror = () => {
        if (!valid(id) || utterance !== part) return;
        stop();
        state("ready", "Couldn’t play this language. The reply is below.");
      };
      timer = setTimeout(part.onerror, 45000);
      try { synth.speak(part); } catch { part.onerror(); }
    }
    next();
  }
  async function submit(text) {
    if (!panel.open || document.hidden || panel.dataset.phase === "waiting") return;
    stop();
    const id = generation;
    text = text.trim();
    if (!text || text.length > 4000) return state("ready", "Please try a shorter message.");
    if (window.reviewPhoneCommand?.(text)) return;
    display("You · " + text);
    state("waiting", "Waiting for Sia…");
    const reply = await send(text).catch(() => null);
    if (!valid(id)) return;
    if (!reply) {
      auto.checked = false;
      state("ready", "Reply unavailable. Check chat before sending again.");
      return;
    }
    draft.value = "";
    display(reply);
    speak(reply, id);
  }
  function listen() {
    if (!panel.open || document.hidden || !Recognition) return;
    stop();
    const id = generation;
    keyboard.hidden = true;
    display("");
    state("listening", "Starting microphone…");
    try {
      const mic = new Recognition();
      recognition = mic;
      mic.lang = lang.value;
      mic.continuous = false;
      mic.interimResults = true;
      mic.onstart = () => { if (valid(id)) state("listening", "Listening…"); };
      mic.onresult = event => {
        if (!valid(id)) return;
        const parts = Array.from(event.results);
        const text = parts.map(part => part[0].transcript).join(" ").trim();
        display(text);
        if (text && parts.every(part => part.isFinal)) submit(text);
      };
      mic.onend = () => {
        if (!valid(id)) return;
        stop();
        state("ready", "No complete phrase heard. Tap to try again.");
      };
      mic.onerror = event => {
        if (!valid(id)) return;
        const errors = {
          "not-allowed":"Microphone blocked. Allow access in browser settings or use your keyboard.",
          "service-not-allowed":"Speech recognition is blocked. Use your keyboard microphone.",
          "audio-capture":"Microphone unavailable. Check your audio device.",
          "no-speech":"No speech detected. Try again when ready.",
          "language-not-supported":"Choose another language or use your keyboard.",
          network:"Speech service unavailable. Check your connection or use your keyboard.",
        };
        fallback(errors[event.error] || "Couldn’t hear you. Try again or use your keyboard.");
      };
      timer = setTimeout(() => {
        if (valid(id)) fallback("Microphone timed out. Tap to try again.");
      }, 60000);
      mic.start();
    } catch { fallback("Couldn’t start the microphone. Use your keyboard or try again."); }
  }
  document.getElementById("voice-launch").onclick = () => {
    stop();
    auto.checked = false;
    draft.value = "";
    display("");
    keyboard.hidden = true;
    start.hidden = false;
    panel.showModal();
    if (!Recognition) fallback("Use your keyboard microphone or type below.");
    else state("ready", canSpeak ? "Tap Start talking when you’re ready." : "Voice input available. Replies will appear as text.");
  };
  start.onclick = () => {
    if (panel.dataset.phase === "ready") return listen();
    stop();
    state("ready", "Paused");
  };
  keyboard.onsubmit = event => {
    event.preventDefault();
    if (!draft.disabled && draft.value.trim()) submit(draft.value);
  };
  function close() {
    stop();
    panel.close();
  }
  document.getElementById("voice-close").onclick = document.getElementById("voice-end").onclick = close;
  panel.addEventListener("close", stop);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && panel.open) close();
  });
  window.addEventListener("pagehide", close);
};
