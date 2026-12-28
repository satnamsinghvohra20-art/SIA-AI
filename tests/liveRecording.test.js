const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const app = fs.readFileSync(require.resolve("../client/app.js"), "utf8");

function setup() {
  const recorders = [], timers = new Map(), sent = [], resumed = [];
  const ctx = vm.createContext({
    SiaVoiceActivity: require("../client/voiceActivity"), Blob, AbortController,
    isLiveModeActive: true, isLiveMuted: false, liveState: "LISTENING",
    liveSegmentVoiceFrames: 0, liveSegmentRecorder: null, liveSegmentTranscribing: null,
    liveMicStream: {}, liveTurn: 1, liveSegmentMaxTimer: null, liveSegmentSilenceTimer: null,
    liveSegmentNativeFinal: false, lastSpokenText: "", accumulatedTranscript: "", silenceTimer: null,
    liveAssistantCaption: {}, liveUserCaption: {}, liveRecognitionLanguageSelect: { value: "en-IN" },
    recognition: null, navigator: {}, console: { warn(){} },
    MediaRecorder: class {
      events = {}; state = "inactive"; mimeType = "audio/webm";
      constructor(){ recorders.push(this); }
      addEventListener(name, fn){ this.events[name] = fn; }
      start(){ this.state = "recording"; }
      stop(){ this.state = "inactive"; }
    },
    window: { setTimeout(fn, ms){ timers.set(ms, fn); return ms; }, clearTimeout: ms => timers.delete(ms) },
    clearTimeout: ms => timers.delete(ms),
    fetch: assert.fail, dispatchLiveConversation: (...args) => sent.push(args),
    scheduleLiveListening: (...args) => resumed.push(args), setLiveMicStatus(){}, addErrorMessage(){},
  });
  ctx.setLiveState = state => { ctx.liveState = state; };
  vm.runInContext(app.slice(app.indexOf("function stopLiveSpeechSegment("), app.indexOf("function getAudioContext(")), ctx);
  return {ctx,recorders,timers,sent,resumed};
}

test("automatic listening recovery keeps the reason a task did not run", () => {
  let resume;
  const ctx = vm.createContext({
    window: { setTimeout(fn) { resume = fn; return 1; } },
    isLiveModeActive: true, isLiveMuted: false, liveListenResumeTimer: null,
    liveStatusText: {}, liveAssistantCaption: {}, liveUserCaption: {}, setLiveMicStatus() {},
    isSiaSpeaking: () => false, setLiveState(state) { ctx.liveState = state; },
    startListening() { ctx.liveAssistantCaption.textContent = "Generic listening hint"; },
  });
  vm.runInContext(app.slice(app.indexOf("function scheduleLiveListening("), app.indexOf("function stopLiveSpeechSegment(")), ctx);
  const warning = "Windows was unsure. Nothing ran.";
  ctx.scheduleLiveListening(1500, warning);
  resume();
  assert.equal(ctx.liveState, "LISTENING");
  assert.equal(ctx.liveAssistantCaption.textContent, warning);
});

test("Live Voice disables the input track through thinking and playback and only resumes when listening", () => {
  const track = { enabled: true };
  const ctx = vm.createContext({
    isLiveMuted: false, liveState: "LISTENING", liveSegmentVoiceFrames: 3,
    liveMicStream: { getAudioTracks: () => [track] },
    liveVoiceOverlay: { classList: { add() {}, remove() {} } },
    liveStatusText: {}, liveModelBadge: {}, setLiveMicStatus() {},
    stopLiveSpeechSegment(discard) { assert.equal(discard, true); },
  });
  vm.runInContext(app.slice(app.indexOf("function setLiveState("), app.indexOf("function setLiveMicStatus(")), ctx);
  for (const mode of ["THINKING", "SPEAKING", "LISTENING", "MUTED", "ERROR"]) {
    ctx.setLiveState(mode);
    assert.equal(track.enabled, mode === "LISTENING", mode);
  }
  ctx.isLiveMuted = true;
  ctx.setLiveState("LISTENING");
  assert.equal(track.enabled, false);
});

test("Live Voice ends one full task over a steady fan and never submits the fan alone", async () => {
  for (const talk of [false, true]) {
    let now = 0;
    let nextFrame;
    const stops = [];
    const ctx = vm.createContext({
      SiaVoiceActivity: require("../client/voiceActivity"),
      Date: { now: () => now }, window: { setTimeout(fn, ms) { if (ms === 25) nextFrame = fn; return ms; } },
      isLiveModeActive: true, isLiveMuted: false, liveState: "LISTENING",
      liveMicPending: false, liveMicStream: null, liveMicRequestId: 0,
      liveAudioBars: [], liveMicStatus: {dataset:{}}, liveSegmentRecorder: null,
      liveSegmentTranscribing: null, liveSegmentVoiceFrames: 0, liveSegmentNativeFinal: false,
      liveSegmentHadVoice: false, liveSegmentLastVoiceAt: 0, lastSpokenText: "",
      liveSegmentSilenceTimer: 0, silenceTimer: 0, LIVE_FINAL_PAUSE_MS: 1200,
      navigator: {mediaDevices:{getUserMedia: async () => ({
        getAudioTracks: () => [{readyState: "live", addEventListener(){}}],
      })}},
      getAudioContext: () => ({
        createMediaStreamSource: () => ({connect(){}}),
        createAnalyser: () => ({getFloatTimeDomainData(samples){
          const speaking = talk && (now >= 1250 && now < 2000 || now >= 3300 && now < 4150);
          samples.fill(speaking ? 0.052 : 0.014);
        }}),
      }),
      MediaRecorder: class {}, clearTimeout(){}, setLiveMicStatus(){}, loseLiveMicrophone: assert.fail,
      startLiveSpeechSegment(){ ctx.liveSegmentRecorder = {}; },
      stopLiveSpeechSegment(){ stops.push(now); ctx.liveSegmentRecorder = null; },
    });
    vm.runInContext(app.slice(app.indexOf("async function startMicVisualizer("), app.indexOf("function stopMicVisualizer(")), ctx);
    await ctx.startMicVisualizer();
    for (now = 25; now < 8500 && !stops.length; now += 25) nextFrame();
    assert.deepEqual(stops, talk ? [6325] : []);
    if (!talk) assert.equal(ctx.liveSegmentHadVoice, false);
  }
});

test("PC mode ignores stale browser speech and never runs an uncertain transcript", async () => {
  const {ctx,recorders,sent,resumed} = setup();
  ctx.SiaVoiceActivity = { ...ctx.SiaVoiceActivity, usesPcDictation: () => true,
    preparePcRecording: async pcm => ({ pcm, connectionId: "paired" }) };
  const requests = [];
  ctx.fetch = async (url, options) => {
    assert.equal(options.headers["X-SIA-Dictation-Connection"], "paired");
    requests.push(url);
    return { ok: true, json: async () => ({ text: "Wrong words", needsReview: true }) };
  };
  ctx.startLiveSpeechSegment();
  ctx.liveSegmentHadVoice = ctx.liveSegmentNativeFinal = true;
  ctx.lastSpokenText = "old speech";
  recorders[0].events.dataavailable({ data: new Blob(["audio"]) });
  ctx.stopLiveSpeechSegment();
  await recorders[0].events.stop();
  assert.deepEqual(requests, ["/api/voice/transcribe/pc"]);
  assert.deepEqual(sent, []);
  assert.equal(resumed.length, 1);
  assert.match(ctx.liveAssistantCaption.textContent, /Nothing ran/);
});

test("Live Voice keeps audio local while Windows starts and discards it on interruption", async () => {
  for (const interrupt of ["muted", "closed", "new turn"]) {
    const {ctx,recorders,timers,sent,resumed} = setup();
    const ready = Promise.withResolvers();
    ctx.SiaVoiceActivity = { ...ctx.SiaVoiceActivity, usesPcDictation: () => true,
      preparePcRecording: () => ready.promise };
    const uploads = [];
    ctx.fetch = url => uploads.push(url);
    ctx.startLiveSpeechSegment();
    ctx.liveSegmentHadVoice = true;
    recorders[0].events.dataavailable({ data: new Blob(["audio"]) });
    ctx.stopLiveSpeechSegment();
    const waiting = recorders[0].events.stop();
    assert.match(ctx.liveAssistantCaption.textContent, /Waiting for Windows/);
    assert.equal(timers.has(60000), false, "transcription deadline starts only after preparation");
    if (interrupt === "muted") ctx.isLiveMuted = true;
    if (interrupt === "closed") ctx.isLiveModeActive = false;
    if (interrupt === "new turn") ctx.liveTurn++;
    ready.resolve({ pcm: new Blob(["pcm"]), connectionId: "paired" });
    await waiting;
    assert.deepEqual(uploads, []);
    assert.deepEqual(sent, []);
    assert.deepEqual(resumed, []);
  }
});

test("a recorder stopping before the track-ended notification discards partial speech", async () => {
  const { ctx, recorders, sent } = setup();
  ctx.liveMicStream = { getAudioTracks: () => [{ readyState: "ended" }] };
  let disconnected = 0;
  ctx.loseLiveMicrophone = () => { disconnected++; };
  ctx.startLiveSpeechSegment();
  ctx.liveSegmentHadVoice = ctx.liveSegmentNativeFinal = true;
  ctx.lastSpokenText = "Open";
  recorders[0].events.dataavailable({ data: new Blob(["audio"]) });
  await recorders[0].events.stop();
  assert.equal(disconnected, 1);
  assert.deepEqual(sent, []);
});

test("Live Voice records the lead-in before speech and recycles silence without uploading", async () => {
  const { ctx, recorders, timers, sent } = setup();
  ctx.startLiveSpeechSegment();
  assert.equal(recorders.length, 1);
  assert.equal(recorders[0].state, "recording");
  timers.get(15000)();
  await recorders[0].events.stop();
  assert.deepEqual(sent, []);
  timers.get(0)();
  assert.equal(recorders.length, 2);
  assert.equal(recorders[1].state, "recording");
  await recorders[0].events.stop();
  assert.equal(ctx.liveSegmentRecorder, recorders[1], "a late stop cannot clear the new recording");
});

test("muting or closing discards a pending recording and does not upload or execute it", async () => {
  for (const key of ["isLiveMuted", "isLiveModeActive"]) {
    const { ctx, recorders, timers, sent } = setup();
    ctx.startLiveSpeechSegment();
    ctx.liveSegmentHadVoice = true;
    recorders[0].events.dataavailable({data:new Blob(["audio"])});
    ctx[key] = key === "isLiveMuted";
    ctx.stopLiveSpeechSegment(true);
    await recorders[0].events.stop();
    assert.equal(ctx.liveSegmentRecorder, null);
    assert.equal(timers.size, 0);
    assert.deepEqual(sent, []);
  }
});

test("incomplete recordings and timed-out transcriptions never dispatch a partial task", async () => {
  for (const failure of ["recording", "timeout"]) {
    const {ctx,recorders,timers,sent,resumed} = setup();
    ctx.startLiveSpeechSegment();
    ctx.liveSegmentHadVoice = true;
    recorders[0].events.dataavailable({data:new Blob(["audio"])});
    const response = Promise.withResolvers();
    ctx.fetch = () => response.promise;
    if(failure === "recording") recorders[0].events.error({error:new Error("Microphone lost")});
    const stopping = recorders[0].events.stop();
    if(failure === "timeout") {
      timers.get(60000)();
      response.resolve({ok:true,json:async()=>({text:"partial task"})});
    }
    await stopping;
    assert.deepEqual(sent, []);
    assert.equal(resumed.length, 1);
    assert.equal(ctx.liveSegmentTranscribing, null);
  }
});
