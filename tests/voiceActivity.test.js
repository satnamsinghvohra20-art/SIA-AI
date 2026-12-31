const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const voiceActivity = require("../client/voiceActivity");

function liveHandler(source) {
  return source.slice(source.indexOf("const pendingChatPosts ="), source.indexOf("function stopWatchingChatWork("))
    + source.slice(source.indexOf("let liveTurn = 0;"), source.indexOf("function openLiveMode()"));
}

test("Live Voice submits a turn once and ignores late speech callbacks after mute or close", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
  const handler = liveHandler(source);
  const requests = [];
  const spoken = [];
  const shown = [];
  const context = vm.createContext({
    setTimeout, clearTimeout, AbortSignal,
    isLiveModeActive: true, isLiveMuted: false, liveState: "LISTENING", historyGeneration: 0,
    activeConversationId: "test-chat", silenceTimer: null, recognition: null, liveAgentSelect: null,
    crypto: { randomUUID: () => "12345678-1111-4000-8000-123456789abc" },
    overrideSelect: null, liveUserCaption: {}, liveAssistantCaption: {}, LIVE_ECHO_FILTER_MS: 200,
    playChime() {}, detectAndLaunchImmediate() {}, SiaVoiceActivity: voiceActivity,
    lastSiaReplyEchoUntil: 0, lastSiaReplyForEcho: "",
    setLiveState: state => { context.liveState = state; }, addUserMessage() {},
    addAssistantMessage: answer => shown.push(answer), addErrorMessage: assert.fail,
    refreshConversationList: async () => {}, speakText: answer => spoken.push(answer),
    fetch: (url, { body }) => new Promise(resolve => requests.push({ url, body: JSON.parse(body), resolve })),
  });
  vm.runInContext(handler, context);
  const send = context.dispatchLiveConversation;
  const first = send("show system info");
  await send("late duplicate");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/chat");
  assert.equal(requests[0].body.conversationId, "test-chat");
  assert.equal(requests[0].body.whatsAppSendId, undefined);
  vm.runInContext("liveTurn++; isLiveMuted = true", context);
  requests[0].resolve({ ok: true, json: async () => ({ answer: "system details" }) });
  await first;
  assert.deepEqual(shown, ["system details"]);
  assert.deepEqual(spoken, []);
  context.isLiveMuted = false;
  context.liveState = "THINKING";
  await send("old transcript", 0);
  assert.equal(context.isMessagingRequest("Message Example Hi, how are you?"), true);
  assert.equal(context.whatsAppSubmissionId("Message Example Hi, how are you?"), "12345678-1111-4000-8000-123456789abc");
  const second = send("send WhatsApp message Example hello", 2);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.message, "send WhatsApp message Example hello");
  assert.equal(requests[1].body.whatsAppSendId, "12345678-1111-4000-8000-123456789abc");
  requests[1].resolve({ ok: true, json: async () => ({ answer: "reply" }) });
  await second;
  assert.deepEqual(spoken, ["reply"]);
  context.liveState = "LISTENING";
  const third = send("switch conversation");
  vm.runInContext("liveTurn++; historyGeneration++; isLiveModeActive = false", context);
  requests[2].resolve({ ok: true, json: async () => ({ answer: "stale reply" }) });
  await third;
  assert.deepEqual(shown, ["system details", "reply"]);
  assert.deepEqual(spoken, ["reply"]);
});

test("a lost Live Voice response checks the original chat without replaying a task", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
  const handler = liveHandler(source);
  const requests = [], errors = [], watches = [];
  let showProgress, failRequest, cleared = false, removed = false;
  const context = vm.createContext({
    isLiveModeActive: true, isLiveMuted: false, liveState: "LISTENING", historyGeneration: 4,
    activeConversationId: "original", silenceTimer: null, recognition: null, liveAgentSelect: null,
    overrideSelect: null, liveUserCaption: {}, liveAssistantCaption: {},
    playChime() {}, detectAndLaunchImmediate() {}, SiaVoiceActivity: voiceActivity,
    lastSiaReplyEchoUntil: 0, lastSiaReplyForEcho: "",
    setLiveState: state => { context.liveState = state; },
    addUserMessage: () => ({ remove() { removed = true; } }),
    addErrorMessage: message => errors.push(message),
    watchChatWork: (...args) => watches.push(args),
    closeLiveMode() { context.isLiveModeActive = false; },
    setTimeout(cb, ms) { if (ms === 6000) showProgress = cb; return 17; },
    clearTimeout(id) { cleared = id === 17; },
    AbortSignal: { timeout: ms => ms },
    fetch(url, options) {
      requests.push([url, options.method, options.signal]);
      return new Promise((_, reject) => { failRequest = reject; });
    },
  });
  vm.runInContext(handler, context);
  const pending = context.dispatchLiveConversation("open calendar");
  showProgress();
  assert.match(context.liveAssistantCaption.textContent, /waiting for a reply/i);
  failRequest(new Error("timeout"));
  await pending;
  assert.deepEqual(requests, [["/api/chat", "POST", 90000]]);
  assert.deepEqual(watches, [["original", 4, true]]);
  assert.equal(context.isLiveModeActive, false);
  assert.ok(cleared && removed);
  assert.match(errors[0], /won’t repeat the task/);
});

function liveReplyProbe(response) {
  const source = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
  const posted = [], spoken = [], shown = [], errors = [], watches = [], resumed = [];
  const ctx = vm.createContext({
    setTimeout, clearTimeout, AbortSignal, isLiveModeActive: true, isLiveMuted: false,
    liveState: "LISTENING", historyGeneration: 1, activeConversationId: "live-chat",
    silenceTimer: null, recognition: null, liveAgentSelect: null, overrideSelect: null,
    liveUserCaption: {}, liveAssistantCaption: {}, SiaVoiceActivity: voiceActivity,
    lastSiaReplyEchoUntil: 0, lastSiaReplyForEcho: "", LIVE_ECHO_FILTER_MS: 200,
    crypto: { randomUUID: () => "unique-turn" },
    playChime() {}, detectAndLaunchImmediate() {}, setLiveState(state) { ctx.liveState = state; },
    addUserMessage: () => ({ dataset: {} }), addAssistantMessage: text => shown.push(text),
    speakText: text => spoken.push(text), refreshConversationList: async () => {},
    addErrorMessage: (...args) => errors.push(args), watchChatWork: (...args) => watches.push(args),
    scheduleLiveListening: (_delay, text) => resumed.push(text),
    closeLiveMode() { ctx.isLiveModeActive = false; },
    fetch: async (url, opts) => { posted.push([url, opts.method]); return response; },
  });
  vm.runInContext(liveHandler(source), ctx);
  return { ctx, posted, shown, spoken, errors, watches, resumed };
}

test("Live Voice leaves a busy request unsent and checks the earlier result once", async () => {
  const probe = liveReplyProbe(Response.json({ code: "CHAT_BUSY" }, { status: 409 }));
  const drafts = [];
  let removed = false;
  probe.ctx.addUserMessage = () => ({ dataset: {}, remove() { removed = true; } });
  probe.ctx.keepUnsentDraft = text => drafts.push(text);
  probe.ctx.busyDraftNotice = "Waiting for earlier work";
  await probe.ctx.dispatchLiveConversation("Sia, open calculator");
  assert.deepEqual(probe.posted, [["/api/chat", "POST"]]);
  assert.deepEqual(drafts, ["open calculator"]);
  assert.equal(probe.ctx.isLiveModeActive, false);
  assert.equal(removed, true);
  assert.deepEqual(probe.watches, [["live-chat", 1, false, null, probe.ctx.busyDraftNotice]]);
  assert.deepEqual([...probe.resumed, ...probe.errors, ...probe.spoken, ...probe.shown], []);
});

test("Live Voice returns a late busy command only to its original chat without speaking or replaying", async () => {
  let release;
  const probe = liveReplyProbe(new Promise(resolve => { release = resolve; }));
  const drafts = [];
  probe.ctx.keepUnsentDraft = (text, files, workflow, id) => drafts.push({ text, count: files.length, workflow, id });
  const response = probe.ctx.dispatchLiveConversation("Sia, open calendar");
  assert.deepEqual(probe.posted, [["/api/chat", "POST"]]);
  probe.ctx.historyGeneration++;
  probe.ctx.activeConversationId = "other-chat";
  release(Response.json({ code: "CHAT_BUSY" }, { status: 409 }));
  await response;
  assert.deepEqual(drafts, [{ text: "open calendar", count: 0, workflow: null, id: "live-chat" }]);
  assert.deepEqual([...probe.resumed, ...probe.errors, ...probe.spoken, ...probe.shown, ...probe.watches], []);
  assert.equal(probe.posted.length, 1);
});

test("Live Voice keeps SIA's provider failures visible and resumes listening without retrying", async () => {
  const { getChatError } = require("../server/chatErrors");
  for (const failure of [
    {code: "AI_PROVIDER_TIMEOUT"},
    {code: "FREE_DAILY_QUOTA_EXHAUSTED"}, {code: "INCOMPLETE_STREAM"}, {code: "AI_RESPONSE_TRUNCATED"},
    new Error("Missing OPENROUTER_API_KEY"), new Error("Model provider returned 429"), new Error("All candidate models failed"),
  ]) {
    const {status, code, message} = getChatError(failure);
    assert.ok([502, 503].includes(status), code);
    const probe = liveReplyProbe(Response.json({error: message, code}, {status}));
    await probe.ctx.dispatchLiveConversation("Tell me a story");
    assert.deepEqual(probe.posted, [["/api/chat", "POST"]]);
    assert.equal(probe.ctx.isLiveModeActive, true, code);
    assert.deepEqual(probe.resumed, [message]);
    assert.deepEqual(probe.errors, [[message]]);
    assert.deepEqual([...probe.spoken, ...probe.shown, ...probe.watches], []);
  }
});

test("an incomplete live success or unknown gateway failure checks history without speaking or resending", async () => {
  for (const response of [
    Response.json({}), Response.json(null), Response.json({answer: "   "}), Response.json({answer: {}}),
    Response.json({error: "upstream disconnected"}, {status: 503}), new Response("gateway", {status: 504}),
  ]) {
    const probe = liveReplyProbe(response);
    await probe.ctx.dispatchLiveConversation("Open Calculator");
    assert.deepEqual(probe.posted, [["/api/chat", "POST"]]);
    assert.deepEqual(probe.watches, [["live-chat", 1, true]]);
    assert.equal(probe.errors[0][1], "unique-turn");
    assert.deepEqual([...probe.spoken, ...probe.shown, ...probe.resumed], []);
  }
});

test("a non-JSON access denial cannot trigger Live Voice history recovery", async () => {
  const probe = liveReplyProbe(new Response("<html>Forbidden</html>", {status: 403}));
  await probe.ctx.dispatchLiveConversation("Open Calculator");
  assert.deepEqual(probe.posted, [["/api/chat", "POST"]]);
  assert.deepEqual(probe.watches, []);
  assert.equal(probe.resumed.length, 1);
  assert.match(probe.resumed[0], /403|access denied/i);
});

test("a delayed recording ignores playback and name-only input even after the echo window has elapsed", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
  const resumed = [];
  const context = vm.createContext({
    isLiveModeActive: true, isLiveMuted: false, liveState: "THINKING", silenceTimer: null, historyGeneration: 0,
    SiaVoiceActivity: voiceActivity, lastSiaReplyEchoUntil: 8000,
    lastSiaReplyForEcho: "I opened the browser for you.",
    scheduleLiveListening: (delay, text) => resumed.push(text),
    fetch: assert.fail, playChime: assert.fail,
  });
  vm.runInContext(liveHandler(source), context);
  await context.dispatchLiveConversation("I opened the browser for you", 0, 500);
  await context.dispatchLiveConversation("Hey Sia!", 0, 10000);
  assert.equal(resumed.length, 2);
  assert.equal(context.lastSpokenText, "");
});

test("browser final results wait for the ongoing recording and mute releases a pending transcription", () => {
  const source = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
  const sent = [];
  let recorderStops = 0;
  const request = new AbortController();
  const context = vm.createContext({
    isLiveModeActive: true, isLiveMuted: false, liveState: "LISTENING", silenceTimer: null,
    SiaVoiceActivity: voiceActivity, lastSiaReplyEchoUntil: 0, liveUserCaption: {},
    LIVE_FINAL_PAUSE_MS: 1200, setTimeout: fn => fn, clearTimeout() {}, window: { clearTimeout() {} },
    liveSegmentRecorder: {}, liveSegmentHadVoice: true,
    stopLiveSpeechSegment: () => { recorderStops += 1; },
    dispatchLiveConversation: text => sent.push(text),
    liveSegmentTranscribing: request, liveListenResumeTimer: null, recognition: null,
  });
  vm.runInContext(source.slice(source.indexOf("function handleLiveSpeechResult"), source.indexOf("let liveTurn = 0;")), context);
  context.handleLiveSpeechResult("Open", true);
  context.silenceTimer();
  assert.deepEqual(sent, []);
  assert.equal(recorderStops, 1, "a recognized pause must stop backup recording even if the audio meter stays active");
  context.liveSegmentRecorder = null;
  context.handleLiveSpeechResult("Open calendar", true);
  context.silenceTimer();
  assert.deepEqual(sent, ["Open calendar"]);
  const start = source.indexOf("function stopListening()");
  vm.runInContext(source.slice(start, source.indexOf("\n}", start) + 2), context);
  context.stopListening();
  assert.equal(request.signal.aborted, true);
  assert.equal(context.liveSegmentTranscribing, null);
});

test("voice activity detects quieter speech while retaining an adaptive noise floor", () => {
  assert.ok(Math.abs(voiceActivity.getThreshold(0.003) - 0.0045) < 1e-12);
  assert.equal(voiceActivity.isVoiceActive(0.005, 0.003), true);
  assert.equal(voiceActivity.isVoiceActive(0.002, 0.003), false);
  assert.equal(voiceActivity.isVoiceActive(0.008, 0.006), false);
});

test("finished neural voice releases its audio element and object URL", () => {
  const calls = [];
  const audio = {
    onended: () => {},
    onerror: () => {},
    pause: () => calls.push("pause"),
    removeAttribute: (name) => calls.push(`remove:${name}`),
    load: () => calls.push("load"),
  };
  const urlApi = { revokeObjectURL: (url) => calls.push(`revoke:${url}`) };

  voiceActivity.releaseAudioResource(audio, "blob:sia-voice", urlApi);

  assert.equal(audio.onended, null);
  assert.equal(audio.onerror, null);
  assert.deepEqual(calls, ["pause", "remove:src", "load", "revoke:blob:sia-voice"]);
});

test("initial speech is not learned as background noise", () => {
  const afterRoomNoise = voiceActivity.updateNoiseFloor(0.003, 0.001, 100);
  const afterImmediateSpeech = voiceActivity.updateNoiseFloor(afterRoomNoise, 0.008, 200);
  assert.ok(afterRoomNoise < 0.003);
  assert.equal(afterImmediateSpeech, afterRoomNoise);
  assert.equal(voiceActivity.isVoiceActive(0.008, afterImmediateSpeech), true);
  assert.equal(voiceActivity.updateNoiseFloor(afterRoomNoise, 0.001, 700), afterRoomNoise, "noise-floor learning ends after startup calibration");
});

test("live voice calibration is bounded and does not learn louder speech", () => {
  const options = { minimum: 0.002, maximum: 0.012, multiplier: 1.5, maximumNoiseFloor: 0.006, adaptationRate: 0.1 };
  let floor = voiceActivity.updateNoiseFloor(0.003, 0.0035, 100, options);
  assert.ok(floor > 0.003 && floor < 0.004);
  assert.equal(voiceActivity.updateNoiseFloor(floor, 0.02, 200, options), floor);
  assert.equal(voiceActivity.updateNoiseFloor(0.0058, 0.008, 300, options), 0.006);
  assert.equal(voiceActivity.isVoiceActive(0.01, 0.006, options), true);
  assert.equal(voiceActivity.isVoiceActive(0.008, 0.006, options), false);
});

test("automatic capture stop waits for two speech frames and a short finishing pause", () => {
  const capture = { noiseFloor: 0.003, voiceFrames: 0, speechStarted: false, lastVoiceAt: 0 };
  assert.equal(voiceActivity.SPEECH_END_SILENCE_MS, 2_200);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.01, 100, 100), null);
  assert.equal(capture.speechStarted, false, "one loud frame is not enough to count as speech");
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.01, 200, 200), null);
  assert.equal(capture.speechStarted, true);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 2_399, 2_399), null);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 2_400, 2_400), "silence");
});

test("Live Voice uses the faster pause only when a final transcript is ready", () => {
  assert.equal(voiceActivity.getLiveSilenceEndMs(), 2_200);
  assert.equal(voiceActivity.getLiveSilenceEndMs({ hasFinalTranscript: false, finalPauseMs: 1_200 }), 2_200);
  assert.equal(voiceActivity.getLiveSilenceEndMs({ hasFinalTranscript: true, finalPauseMs: 1_200 }), 1_200);
  assert.equal(voiceActivity.getLiveSilenceEndMs({ hasFinalTranscript: true, finalPauseMs: 5000 }), 2_200);
  assert.equal(voiceActivity.getLiveSilenceEndMs({ hasFinalTranscript: true, finalPauseMs: 10 }), 500);
});

test("short pauses do not stop capture and renewed speech resets the silence timer", () => {
  const capture = { noiseFloor: 0.003, voiceFrames: 0, speechStarted: false, lastVoiceAt: 0 };
  voiceActivity.updateCaptureFrame(capture, 0.01, 100, 100);
  voiceActivity.updateCaptureFrame(capture, 0.01, 200, 200);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 1_900, 1_900), null);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.01, 2_000, 2_000), null);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.01, 2_100, 2_100), null);
  assert.equal(capture.lastVoiceAt, 2_100);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 4_299, 4_299), null);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 4_300, 4_300), "silence");
});

test("chat and live audio finish after a pause over continuous background sound", () => {
  for (const interval of [25, 100]) {
    for (const baseline of [0.001, 0.006, 0.012, 0.02]) {
      const capture = { noiseFloor: 0.003 };
      let finish;
      for (let now = 0; now < 22000; now += interval) {
        const speaking = (now >= 900 && now < 1800) || (now >= 3100 && now < 4000);
        const level = speaking ? (now % 300 === 0 ? 0.08 : 0.04) : baseline * (now % 200 ? 1.03 : 0.97);
        capture.noiseFloor = voiceActivity.updateNoiseFloor(capture.noiseFloor, level, now);
        const reason = voiceActivity.updateCaptureFrame(capture, level, now, now);
        if (reason) {
          finish = { reason, now };
          break;
        }
      }
      assert.deepEqual(finish, { reason: "silence", now: 4000 - interval + 2200 });
    }
  }
});

test("steady noise alone never triggers upload and the threshold recovers in a quieter room", () => {
  const capture = { noiseFloor: 0.003 };
  for (let t = 0; t <= 20000; t += 100) {
    const reason = voiceActivity.updateCaptureFrame(capture, 0.015, t, t);
    assert.equal(reason, t < 20000 ? null : "no-speech");
  }
  assert.equal(capture.speechStarted, false);
  assert.ok(capture.activity.levels.length < 12);
  for (let t = 20100; t <= 21200; t += 100) voiceActivity.updateCaptureFrame(capture, 0.001, t, t);
  for (let t = 21300; t <= 21600; t += 100) voiceActivity.updateCaptureFrame(capture, 0.008, t, t);
  assert.equal(capture.speechStarted, true);
});

test("early Windows preparation sends no audio, reuses one connection and respects cancellation and sign-in", async () => {
  for (const scenario of ["ready", "auth", "cancel"]) {
    const requests = [];
    const waiting = Promise.withResolvers();
    const window = {
      setTimeout, clearTimeout,
      fetch(url, opts) { requests.push([url, opts.method, opts.body, opts.signal]); return waiting.promise; },
      OfflineAudioContext: class {
        async decodeAudioData() {
          return { sampleRate: 16000, numberOfChannels: 1, length: 2, getChannelData: () => [0.5, -1] };
        }
      },
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../client/voiceActivity"), "utf8"), { window, Blob, AbortController });
    const { startPcPreparation, preparePcRecording } = window.SiaVoiceActivity;
    startPcPreparation({ pc: false });
    assert.equal(requests.length, 0);
    const capture = { pc: true };
    startPcPreparation(capture);
    startPcPreparation(capture);
    assert.deepEqual(requests, [["/api/voice/prepare-pc", "POST", undefined, capture.transcription.signal]]);
    if (scenario === "cancel") capture.transcription.abort();
    waiting.resolve({ ok: scenario !== "auth", status: scenario === "auth" ? 401 : 200,
      json: async () => ({ connectionId: "paired-at-speech-start" }) });
    await capture.pcReady;
    const prepared = preparePcRecording(new Blob(["test"]), capture.transcription, false, capture.pcReady);
    if (scenario === "ready") {
      const result = await prepared;
      assert.equal(result.connectionId, "paired-at-speech-start");
      assert.equal(result.pcm.size, 4);
    } else if (scenario === "auth") {
      await assert.rejects(prepared, { authRequired: true });
    } else {
      await assert.rejects(prepared, /aborted/i);
    }
    assert.equal(requests.length, 1);
  }
});

test("Windows preparation checks readiness without uploading and fails closed on a late response", async () => {
  for (const scenario of ["ready", "error", "timeout", "cancel"]) {
    const waiting = Promise.withResolvers();
    const controller = new AbortController();
    let deadline, cleared = false;
    const requests = [];
    const window = {
      setTimeout(fn, ms) { assert.equal(ms, 105000); deadline = fn; return 77; },
      clearTimeout(id) { assert.equal(id, 77); cleared = true; },
      fetch(url, opts) { requests.push([url, opts.method, opts.body]); return waiting.promise; },
      OfflineAudioContext: class {
        async decodeAudioData() {
          return { sampleRate: 16000, numberOfChannels: 1, length: 2, getChannelData: () => [0.5, -1] };
        }
      },
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../client/voiceActivity"), "utf8"), { window, Blob });
    const prepared = window.SiaVoiceActivity.preparePcRecording(new Blob(["test"]), controller);
    if (scenario === "timeout") deadline();
    if (scenario === "cancel") controller.abort();
    waiting.resolve({ ok: scenario !== "error", json: async () => ({ connectionId: "current", error: "PC disconnected" }) });
    if (scenario === "ready") {
      const result = await prepared;
      assert.equal(result.connectionId, "current");
      assert.equal(result.pcm.size, 4);
    } else {
      await assert.rejects(prepared, /took too long|aborted|PC disconnected/i);
    }
    assert.deepEqual(requests, [["/api/voice/prepare-pc", "POST", undefined]]);
    assert.equal(cleared, true);
  }
});

test("a missed PC phrase must be sustained, varied and followed by silence before recovery", async () => {
  for (const kind of ["silence", "click", "fan", "cutoff", "speech"]) {
    const samples = new Float32Array(16000 * 20);
    if (kind === "click") samples.fill(.4, 100, 150);
    if (kind === "fan") samples.fill(.02, 0, 16000 * 8);
    if (kind === "speech" || kind === "cutoff") {
      const start = kind === "speech" ? 8000 : samples.length - 16000;
      for (let i = 0; i < 16000; i++) samples[start + i] = (i % 2400 < 1200 ? .08 : .02) * Math.sin(i / 9);
    }
    const calls = [];
    const window = {
      setTimeout, clearTimeout,
      fetch: async url => { calls.push(url); return {ok:true, json:async () => ({connectionId:"paired"})}; },
      OfflineAudioContext: class {
        async decodeAudioData() {
          return { sampleRate: 16000, numberOfChannels: 1, length: samples.length, getChannelData: () => samples };
        }
      },
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../client/voiceActivity"), "utf8"), { window, Blob });
    const pending = window.SiaVoiceActivity.preparePcRecording(new Blob(["test"]), new AbortController(), true);
    if (kind === "speech") {
      const result = await pending;
      assert.ok(result.pcm.size >= 32000 && result.pcm.size <= 72000);
      assert.deepEqual(calls, ["/api/voice/prepare-pc"]);
    } else {
      await assert.rejects(pending, /did not hear/, kind);
      assert.deepEqual(calls, []);
    }
  }
});

test("a selected microphone is requested exactly across recorded dictation modes", () => {
  const storage = new Map();
  const open = () => {
    const window = { localStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    } };
    vm.runInNewContext(fs.readFileSync(require.resolve("../client/voiceActivity"), "utf8"), { window });
    return window.SiaVoiceActivity;
  };
  const voice = open();
  voice.selectMicrophone("fixture-usb-mic");
  for (const pc of [false, true]) {
    assert.equal(open().recordingConstraints(pc).deviceId.exact, "fixture-usb-mic");
  }
  voice.selectMicrophone("");
  assert.equal(open().recordingConstraints(false).deviceId, undefined);
});

test("automatic capture reports no speech after its twenty-second listening timeout", () => {
  const capture = { noiseFloor: 0.003, voiceFrames: 0, speechStarted: false, lastVoiceAt: 0 };
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 19_999, 19_999), null);
  assert.equal(voiceActivity.updateCaptureFrame(capture, 0.001, 20_000, 20_000), "no-speech");
});

test("voice activity threshold stays bounded and available before the main app script", () => {
  assert.equal(voiceActivity.getThreshold(1), 0.03);
  assert.equal(voiceActivity.getThreshold(Number.NaN), 0.003);

  const context = {};
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "client", "voiceActivity.js"), "utf8"), context);
  assert.equal(typeof context.SiaVoiceActivity?.isVoiceActive, "function");

  const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
  assert.match(html, /src="voiceActivity\.js\?v=1\.0\.21"[\s\S]*src="app\.js\?v=/);
});

test("chat microphone explains automatic submission after speech", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
  assert.match(html, /id="mic-btn"[^>]*title="[^"]*one voice instruction[^\"]*Sia Live/i);
  assert.doesNotMatch(html, /id="mic-btn"[^>]*title="[^"]*click again to transcribe/i);
  assert.match(html, /id="live-voice-btn"[^>]*title="[^"]*speak naturally[^\"]*mute or close it to stop/i);
  assert.match(html, /Sia listens while Live Voice is open/i);
  assert.match(html, /id="live-mic-status"[^>]*role="status"/);
  assert.doesNotMatch(html, /live-voice-btn[^>]*say ‘Sia’[^>]*then give your request/i);
});

test("optional Sia prefix parser accepts common transcription variants", () => {
  assert.equal(voiceActivity.parseWakeCommand("Hey Sia, open calculator"), "open calculator");
  assert.equal(voiceActivity.parseWakeCommand("Sia"), "");
  assert.equal(voiceActivity.parseLiveCommand("Sia"), "");
  assert.equal(voiceActivity.stripWakePrefix("Hey Sia, open calculator"), "open calculator");
  assert.equal(voiceActivity.stripWakePrefix("Sierra, remind me about the meeting"), "remind me about the meeting");
  assert.equal(voiceActivity.stripWakePrefix("Please ask Sia to open calculator"), "Please ask Sia to open calculator");
  assert.equal(voiceActivity.parseWakeCommand("Voice text OK Hello. Hello, hello."), "OK Hello. Hello, hello.");
  assert.equal(voiceActivity.parseWakeCommand("Hello, please open calculator"), null);
  assert.equal(voiceActivity.chooseSpeechAlternative(["Sia", "open calculator"]), "open calculator");
  assert.equal(voiceActivity.chooseSpeechAlternative([
    { transcript: "Sia", confidence: 0.92 },
    { transcript: "open calculator", confidence: 0.81 },
  ]), "open calculator");
  assert.equal(voiceActivity.chooseSpeechAlternative(["Sia", "Sia, open calculator"]), "Sia, open calculator");
  assert.equal(voiceActivity.chooseSpeechAlternative(["open calculator", "bring up the calculator"]), "open calculator");
});

test("Live Voice retains finalized speech chunks until the pause submits the full request", () => {
  const first = voiceActivity.combineTranscriptParts("", "Open the calendar", "for");
  assert.deepEqual(first, { committed: "Open the calendar", current: "Open the calendar for" });

  const second = voiceActivity.combineTranscriptParts(first.committed, "for me and show next week", "");
  assert.deepEqual(second, {
    committed: "Open the calendar for me and show next week",
    current: "Open the calendar for me and show next week",
  });

  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.match(app, /const transcript = SiaVoiceActivity\.combineTranscriptParts\(accumulatedTranscript, final, interim\);[\s\S]*?accumulatedTranscript = transcript\.committed;/);
  assert.match(app, /const silenceEndMs = SiaVoiceActivity\.getLiveSilenceEndMs\(\{[\s\S]*?hasFinalTranscript: liveSegmentNativeFinal/);
  assert.match(app, /Date\.now\(\) - liveSegmentLastVoiceAt >= silenceEndMs/);
  assert.match(app, /const LIVE_FINAL_PAUSE_MS = 1_200/);
  assert.match(app, /const LIVE_INTERIM_PAUSE_MS = 2_500/);
  assert.match(app, /liveSegmentNativeFinal = Boolean\(final && !interim\)/);
  assert.match(app, /if \(!discard && nativeFinal && nativeText\) \{\s*dispatchLiveConversation\(nativeText, null, capturedAt\)/);
  assert.match(app, /const transcript = String\(result\.text \|\| ""\)\.trim\(\)/);
  assert.match(app, /setLiveState\("THINKING"\);[\s\S]*?fetch\(pc \? "\/api\/voice\/transcribe\/pc" : "\/api\/voice\/transcribe"/);
  assert.match(app, /I caught only part of that request\. Please repeat the full task\./);
  assert.match(app, /Converting speech to text\. No task has started yet/);
  assert.equal((app.match(/addErrorMessage\(message\);\s*scheduleLiveListening\(1200, message\);/g) || []).length, 2);
  assert.equal((app.match(/scheduleLiveListening\(1200, message\);/g) || []).length, 2, "empty and failed transcriptions must resume listening without hiding the useful message");
});

test("Live Voice uses float audio samples and calibrates background noise only at startup", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.match(app, /const dataArray = new Float32Array\(liveAnalyser\.fftSize\)/);
  assert.match(app, /typeof liveAnalyser\.getFloatTimeDomainData === "function"/);
  assert.match(app, /liveAnalyser\.getFloatTimeDomainData\(dataArray\)/);
  assert.match(app, /liveAnalyser\.getByteTimeDomainData\(byteDataArray\)/);
  assert.match(app, /calibrationElapsed < 600/);
  assert.match(app, /maximumNoiseFloor: 0\.006/);
  assert.doesNotMatch(app, /liveNoiseFloor = liveNoiseFloor \* 0\.96 \+ rms \* 0\.04/);
});

test("Live Voice filters recent SIA playback without suppressing unrelated user requests", () => {
  assert.equal(voiceActivity.isLikelySpeechEcho("Go ahead with your next request", "I’m here. Go ahead with your next request."), true);
  assert.equal(voiceActivity.isLikelySpeechEcho("Done sir", "Done, sir. I opened Calculator."), true);
  assert.equal(voiceActivity.isLikelySpeechEcho("सिया आपकी मदद के लिए तैयार है", "सिया आपकी मदद के लिए तैयार है"), true);
  assert.equal(voiceActivity.isLikelySpeechEcho("Open Calculator", "I’m here. Go ahead with your next request."), false);
  assert.equal(voiceActivity.isLikelySpeechEcho("कैलकुलेटर खोलो", "सिया आपकी मदद के लिए तैयार है"), false);
  assert.equal(voiceActivity.isLikelySpeechEcho("Sia, remind me tomorrow", "I’m here. Go ahead with your next request."), false);
});

test("Live Voice accepts direct requests with an optional Sia prefix", () => {
  assert.equal(voiceActivity.parseLiveCommand("Sia, open the meeting notes"), "open the meeting notes");
  assert.equal(voiceActivity.parseLiveCommand("open the meeting notes"), "open the meeting notes");
  assert.equal(voiceActivity.parseLiveCommand("Also summarize the action items"), "Also summarize the action items");
  assert.equal(voiceActivity.parseLiveCommand("Sia"), "");
  assert.equal(voiceActivity.parseLiveCommand("   "), null);
});

test("Live Voice captures user audio only while listening, never during Sia playback or processing", () => {
  assert.equal(voiceActivity.canCaptureLiveInput({ active: true, muted: false, state: "LISTENING" }), true);
  assert.equal(voiceActivity.canCaptureLiveInput({ active: true, muted: false, state: "SPEAKING" }), false);
  assert.equal(voiceActivity.canCaptureLiveInput({ active: true, muted: false, state: "THINKING" }), false);
  assert.equal(voiceActivity.canCaptureLiveInput({ active: true, muted: true, state: "LISTENING" }), false);
  assert.equal(voiceActivity.canCaptureLiveInput({ active: false, muted: false, state: "LISTENING" }), false);

  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.match(app, /recognition\.onresult = \(event\) => \{\s*if \(!SiaVoiceActivity\.canCaptureLiveInput/);
  assert.match(app, /recognition\.onstart = \(\) => \{\s*isListening = true;[\s\S]*?if \(!SiaVoiceActivity\.canCaptureLiveInput[\s\S]*?shouldBeListening = false;/);
  assert.match(app, /recognition\.onerror = \(event\) => \{[\s\S]*?if \(!SiaVoiceActivity\.canCaptureLiveInput[\s\S]*?shouldBeListening = false;/);
  assert.match(app, /recognition\.onend = \(\) => \{[\s\S]*?if \(shouldBeListening && SiaVoiceActivity\.canCaptureLiveInput/);
  assert.ok(app.includes("SiaVoiceActivity.parseLiveCommand(text)"));
  assert.doesNotMatch(app, /liveWakeWordHeard|LIVE_WAKE_WORD_TIMEOUT_MS|Say ‘Sia’ followed by your request/);
  assert.match(app, /function startLiveSpeechSegment\(\) \{\s*if \(!SiaVoiceActivity\.canCaptureLiveInput/);
  assert.match(app, /liveAudioBars\.forEach\(\(bar, index\) => \{[\s\S]*?bar\.style\.height/);
  assert.match(app, /Voice detected — finish your request, then pause to send/);
  assert.match(app, /Mic is connected, but no voice level is detected/);
  assert.match(app, /if \(!isLiveModeActive \|\| requestId !== liveMicRequestId\) \{\s*requestedStream\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(app, /function stopMicVisualizer\(\) \{\s*liveMicRequestId \+= 1;/);
  assert.match(app, /liveMicStream\?\.getAudioTracks\(\)\.forEach\(\(track\) => \{ track\.enabled = false; \}\)/);
  assert.match(app, /function startListening\(\) \{\s*if \(liveListenResumeTimer\)[\s\S]*?if \(!isLiveModeActive \|\| isLiveMuted \|\| liveState === "THINKING" \|\| liveState === "SPEAKING"\) return;/);
  assert.match(app, /function startListening\(\)[\s\S]*?startLiveSpeechSegment\(\);\s*return;/);
  assert.match(app, /if \(isSiaSpeaking\(\)\) \{\s*showVoiceCaptureError/);
  assert.match(app, /const LIVE_POST_SPEECH_GUARD_MS = 900/);
  assert.match(app, /function scheduleLiveListening\([\s\S]*?Getting ready to listen/);
  assert.match(app, /function setLiveState\(state, message = ""\) \{\s*liveState = state;[\s\S]*?if \(state !== "LISTENING"\) \{\s*stopLiveSpeechSegment\(true\);\s*liveSegmentVoiceFrames = 0;/);
  assert.match(app, /Date\.now\(\) <= lastSiaReplyEchoUntil && SiaVoiceActivity\.isLikelySpeechEcho\(text, lastSiaReplyForEcho\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "client", "voiceActivity.js"), "utf8"), /function isLikelySpeechEcho\([\s\S]*?return matches >= 4/);
  assert.doesNotMatch(app, /Instant Barge-In: if user speaks loudly while assistant is speaking/);
});

test("voice replies default to natural TTS and request microphone echo cancellation", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.ok(app.includes('const VOICE_PROFILE_VERSION = "natural-conversation-v1"'));
  assert.ok(app.includes('? (localStorage.getItem("sia_voice_engine") || "elevenlabs")'));
  assert.ok(app.includes(': true;'));
  assert.ok(app.includes('localStorage.setItem(VOICE_PROFILE_VERSION_KEY, VOICE_PROFILE_VERSION)'));
  assert.deepEqual(voiceActivity.recordingConstraints(false), { echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  assert.deepEqual(voiceActivity.recordingConstraints(true), { echoCancellation: true, noiseSuppression: false, autoGainControl: false });
  assert.ok(app.includes("const LIVE_FINAL_PAUSE_MS = 1_200"));
  assert.ok(app.includes("const LIVE_INTERIM_PAUSE_MS = 2_500"));
  assert.ok(app.includes("SiaVoiceActivity.getLiveSilenceEndMs"));
  assert.match(app, /liveSegmentMaxTimer = window\.setTimeout\(\(\) => \{\s*liveSegmentDiscard = true;\s*stopLiveSpeechSegment\(\);\s*\}, 180_000\)/);
  assert.match(app, /let currentAudioObjectUrl = null/);
  assert.match(app, /let currentTtsRequestId = 0/);
  assert.match(app, /let currentTtsAbortController = null/);
  assert.match(app, /const TTS_REQUEST_TIMEOUT_MS = 15_000/);
  assert.match(app, /SiaVoiceActivity\.releaseAudioResource\(audio, objectUrl, URL\)/);
  assert.match(app, /if \(requestId !== currentTtsRequestId\) return/);
  assert.match(app, /currentTtsAbortController\?\.abort\(\)/);
  assert.match(app, /signal: ttsController\.signal/);
});

test("Live Voice records a local backup when native speech recognition misses a complete utterance", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.match(app, /if \(canCapture && typeof MediaRecorder !== "undefined"\) \{[\s\S]*?startLiveSpeechSegment\(\);[\s\S]*?getLiveSilenceEndMs\([\s\S]*?Date\.now\(\) - liveSegmentLastVoiceAt >= silenceEndMs/);
  assert.doesNotMatch(app, /function startLiveSpeechSegment\(\) \{\s*if \([\s\S]*?!liveSpeechFallbackActive/);
  assert.match(app, /liveSegmentRecorder \|\| liveSegmentTranscribing \|\| !liveMicStream/);
});

test("Live Voice defaults to English (India) and offers explicit speech language choices", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
  assert.ok(html.includes('<option value="en-IN" selected>🇮🇳 English (India)</option>'));
  assert.ok(html.includes('<option value="en-US">🇺🇸 English (US)</option>'));
  assert.ok(html.includes('<option value="hi-IN">🇮🇳 Hindi (India)</option>'));
  assert.ok(app.includes('recognition.lang = liveRecognitionLanguageSelect?.value || "en-IN"'));
  assert.ok(app.includes("recognition.maxAlternatives = 3"));
  assert.ok(app.includes('localStorage.setItem(LIVE_SPEECH_LANGUAGE_KEY, language)'));
  assert.match(app, /"X-SIA-Transcription-Language": SiaVoiceActivity\.getTranscriptionLanguageCode\([\s\S]*?liveRecognitionLanguageSelect\?\.value,[\s\S]*?recognition\?\.lang,[\s\S]*?navigator\.language/);
  assert.equal(voiceActivity.getTranscriptionLanguageCode("hi-IN", "en-IN", "en-US"), "hi", "the selected Hindi locale must win in audio-transcription fallback mode");
  assert.equal(voiceActivity.getTranscriptionLanguageCode("", "hi-IN", "en-US"), "hi");
  assert.equal(voiceActivity.getTranscriptionLanguageCode("not-a-locale", "", "en-IN"), "en");
  assert.equal(voiceActivity.getTranscriptionLanguageCode("invalid", "", ""), "");
});
