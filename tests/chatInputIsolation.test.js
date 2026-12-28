const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const src = require("node:fs").readFileSync(require.resolve("../client/app.js"), "utf8");
function setup() {
  const readers = [], events = {}, response = Promise.withResolvers();
  const noop = () => {};
  const ctx = vm.createContext({
    pendingAttachedFiles: ["old"], renderFileChips: noop, Blob, AbortController,
    SiaVoiceActivity: require("../client/voiceActivity"), liveRecognitionLanguageSelect: { value: "hi-IN" },
    isLiveModeActive: false, liveState: "IDLE", currentAudioElement: null,
    deviceOverlay: { hidden: false }, stopDesktopPairStatusPolling: noop,
    input: { value: "", placeholder: "", focus: noop }, micBtn: { addEventListener(_, fn) { events.click = fn; } },
    composer: { requestSubmit() { events.submitted = true; } }, sendBtn: { disabled: false }, editingMessageId: null,
    showVoiceCaptureError: (_, error) => { events.failure = error.message; },
    deviceMicBtn: { disabled: false }, deviceRunBtn: { disabled: false },
    FileReader: class { readAsText(){ readers.push(this); } readAsDataURL(){ readers.push(this); } },
    window: { isSecureContext: true, setTimeout: (fn, ms) => { events[ms] = fn; return ms; }, clearTimeout: noop },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    MediaRecorder: class {
      start(){ this.state = "recording"; events.started = true; }
      stop(){ this.state = "inactive"; events.stopped = true; }
      addEventListener(k, fn){ events[k] = fn; }
    },
    isSiaSpeaking: () => false, startVoiceActivityDetection: async capture => { events.capture = capture; return true; },
    setVoiceCaptureStatus: noop, fetch: (url, options) => { events.request = options; return response.promise; },
  });
  for (const [start,end] of [
    ["let activeVoiceCapture =", "const defaultMicPlaceholder"],
    ["function stopVoiceCapture(", "async function startVoiceActivityDetection("],
    ["async function toggleVoiceCapture(", "// Keep browser-native speech recognition"],
    ["function closeDevicePanel()", "function deviceLogLine("],
    ["async function handleFiles(", "if (attachBtn && fileInput)"],
  ]) {
    const i = src.indexOf(start);
    vm.runInContext(src.slice(i, src.indexOf(end,i)),ctx);
  }
  return { ctx, readers, events, response };
}

test("the chat and device meter catches short syllables between polls while filtering a single click", async () => {
  for (const speech of [true, false]) {
    const { ctx } = setup();
    let now = 0, sample, interval, stopped;
    ctx.Date = { now: () => now };
    ctx.window.AudioContext = class {
      state = "running";
      sampleRate = 48000;
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() {
        return { getFloatTimeDomainData(buffer) {
          // The analyser holds only its latest window of sound.
          for (let i = 0; i < buffer.length; i++) {
            const at = now - (buffer.length - i) / 48;
            buffer[i] = (speech ? [935, 1335, 1735].some(start => at >= start && at < start + 78)
              : at >= 975 && at < 978) ? 0.07 : 0;
          }
        } };
      }
    };
    ctx.window.setInterval = (fn, ms) => { sample = fn; interval = ms; return 1; };
    ctx.stopVoiceCapture = (_, reason) => { stopped = reason; };
    vm.runInContext(src.slice(src.indexOf("async function startVoiceActivityDetection("),
      src.indexOf("const dictationSource =")), ctx);
    await ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
    for (now = interval; now <= 20100 && !stopped; now += interval) sample();
    assert.equal(stopped, speech ? "silence" : "no-speech");
  }
});

test("a chat change drops attached, processing and unread files", async () => {
  const {ctx, readers, response} = setup();
  await ctx.handleFiles([{name:"a.txt",type:"text/plain"},{name:"b.png",type:"image/png"}]);
  const pending = readers.map(reader => reader.onload({target:{result:"data"}}));
  ctx.cancelConversationInputs();
  response.resolve({ok:true,json:async () => ({ok:true,file:"private"})});
  await Promise.all(pending);
  assert.equal(ctx.pendingAttachedFiles.length,0);
});

test("a recovered recording always requires review, and cloud mode never uploads a missed phrase", async () => {
  for (const pc of [true, false]) {
    const {ctx, events, response} = setup();
    ctx.addErrorMessage = message => { events.notice = message; };
    ctx.SiaVoiceActivity = { ...ctx.SiaVoiceActivity, usesPcDictation: () => pc,
      preparePcRecording: async (pcm, _controller, recovery) => {
        assert.equal(recovery, true);
        return { pcm, connectionId: "paired" };
      } };
    await ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
    events.capture.noSpeech = true;
    events.capture.speechStarted = false;
    events.dataavailable({data:new Blob(["test"])});
    response.resolve({ok:true,json:async () => ({text:"check system information",needsReview:false})});
    await events.stop();
    if (pc) {
      assert.equal(ctx.input.value, "check system information");
      assert.match(events.notice, /No task has started/);
    } else {
      assert.equal(events.request, undefined);
      assert.match(events.failure, /did not hear/);
    }
  }
});

for (const device of [false, true]) test("uncertain PC dictation stays editable with no action, device = " + device, async () => {
  const {ctx, events, response} = setup();
  ctx.deviceInstruction = { value: "", focus(){} };
  ctx.deviceLogLine = ctx.addErrorMessage = message => { events.notice = message; };
  ctx.SiaVoiceActivity = { ...ctx.SiaVoiceActivity, usesPcDictation: () => true,
    preparePcRecording: async pcm => ({ pcm, connectionId: "paired" }) };
  const sent = [];
  await ctx.toggleVoiceCapture(device ? ctx.deviceMicBtn : ctx.micBtn, text => sent.push(text));
  events.dataavailable({data:new Blob(["test"])});
  response.resolve({ok:true,json:async () => ({text:"please check",needsReview:true})});
  await events.stop();
  assert.deepEqual(sent, []);
  assert.equal(events.failure, undefined);
  assert.equal(events.request.headers["X-SIA-Dictation-Connection"], "paired");
  assert.equal((device ? ctx.deviceInstruction : ctx.input).value, "please check");
  assert.match(events.notice, /No task has started/);
});

for (const device of [false,true]) test("abandoning PC speech during startup sends no recording, device = " + device, async () => {
  const {ctx, events} = setup();
  const warm = Promise.withResolvers();
  let signal;
  ctx.SiaVoiceActivity = { ...ctx.SiaVoiceActivity, usesPcDictation: () => true,
    preparePcRecording: (_, controller) => { signal = controller.signal; return warm.promise; } };
  await ctx.toggleVoiceCapture(device ? ctx.deviceMicBtn : ctx.micBtn, assert.fail);
  events.dataavailable({data:new Blob(["recording"])});
  const stopped = events.stop();
  if (device) ctx.closeDevicePanel();
  else ctx.cancelConversationInputs();
  assert.equal(signal.aborted, true);
  warm.resolve({ pcm: new Blob(["audio"]), connectionId: "old" });
  await stopped;
  assert.equal(events.request, undefined);
  assert.equal(events.failure, undefined);
});

for (const switchChat of [true,false]) test("voice transcription with chat switch = " + switchChat, async () => {
  const {ctx, events, response} = setup();
  const sent = [];
  await ctx.toggleVoiceCapture({}, text => sent.push(text));
  events.dataavailable({data:new Blob(["audio"])});
  const pending = events.stop();
  if (switchChat) ctx.cancelConversationInputs();
  response.resolve({ok:true,json:async () => ({text:"open calendar"})});
  await pending;
  assert.deepEqual(sent,switchChat ? [] : ["open calendar"]);
});

test("finishing a recording cannot reactivate a busy device microphone", async () => {
  const { ctx, events, response } = setup();
  await ctx.toggleVoiceCapture(ctx.deviceMicBtn, () => { ctx.deviceRunBtn.disabled = true; });
  events.dataavailable({data:new Blob(["audio"])});
  const pending = events.stop();
  response.resolve({ok:true,json:async () => ({text:"list running apps"})});
  await pending;
  assert.equal(ctx.deviceRunBtn.disabled, true);
  assert.equal(ctx.deviceMicBtn.disabled, true);
});

test("closing Device Control cancels permission requests and releases late microphone access", async () => {
  const { ctx, events } = setup();
  const permission = Promise.withResolvers();
  ctx.navigator.mediaDevices.getUserMedia = () => permission.promise;
  const pending = ctx.toggleVoiceCapture(ctx.deviceMicBtn, assert.fail);
  ctx.closeDevicePanel();
  let stopped = false;
  permission.resolve({ getTracks: () => [{ stop() { stopped = true; } }] });
  await pending;
  assert.equal(stopped, true);
  assert.equal(events.started, undefined);
});

test("a panel closed while recording discards the device instruction", async () => {
  const { ctx, events, response } = setup();
  const sent = [];
  await ctx.toggleVoiceCapture(ctx.deviceMicBtn, text => sent.push(text));
  events.dataavailable({data:new Blob(["private audio"])});
  ctx.closeDevicePanel();
  response.resolve({ok:true,json:async () => ({text:"open calendar"})});
  await events.stop();
  assert.equal(events.stopped, true);
  assert.equal(events.request, undefined);
  assert.deepEqual(sent, []);
});

test("a chat switch aborts transcription and does not dispatch a late reply", async () => {
  const { ctx, events, response } = setup();
  await ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
  events.dataavailable({data:new Blob(["audio"])});
  const pending = events.stop();
  ctx.cancelConversationInputs();
  response.resolve({ok:true,json:async () => ({text:"open calendar"})});
  await pending;
  assert.equal(events.request.signal?.aborted, true);
  assert.equal(events.request.headers["X-SIA-Transcription-Language"], "hi");
});

test("cancelling a pending permission request cannot interfere with a new capture on the same button", async () => {
  const { ctx, events } = setup();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let requests = 0, oldStops = 0;
  ctx.navigator.mediaDevices.getUserMedia = () => (++requests === 1 ? first.promise : second.promise);
  const stale = ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
  ctx.cancelVoiceCapture(ctx.micBtn);
  const current = ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
  first.resolve({getTracks:()=>[{stop(){oldStops++;}}]});
  await stale;
  assert.equal(oldStops, 1);
  second.resolve({getTracks:()=>[]});
  await current;
  assert.equal(vm.runInContext("activeVoiceCapture",ctx), events.capture);
  assert.equal(events.capture.recorder.state, "recording");
});

test("an expired transcription cannot execute even if the transport returns late", async () => {
  const { ctx, events, response } = setup();
  const sent = [];
  await ctx.toggleVoiceCapture(ctx.micBtn, text => sent.push(text));
  events.dataavailable({data:new Blob(["audio"])});
  const pending = events.stop();
  events[60000]?.();
  response.resolve({ok:true,json:async () => ({text:"open calendar"})});
  await pending;
  assert.deepEqual(sent, []);
  assert.match(events.failure, /timed out/i);
  assert.equal(vm.runInContext("activeVoiceCapture", ctx), null);
});

test("unplug before a recorder stop event prevents partial chat and device commands", async () => {
  for (const device of [false, true]) {
    const { ctx, events } = setup();
    const track = { readyState: "live", stop() {} };
    ctx.navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [track], getAudioTracks: () => [track] });
    await ctx.toggleVoiceCapture(device ? ctx.deviceMicBtn : ctx.micBtn, assert.fail);
    events.capture.speechStarted = true;
    events.dataavailable({data:new Blob(["truncated"])});
    track.readyState = "ended";
    await events.stop();
    assert.equal(events.request, undefined);
    assert.match(events.failure, /disconnected/);
  }
});

test("manual stop without speech and recorder failure never send partial audio", async () => {
  for (const mode of ["silent", "error", "limit"]) {
    const { ctx, events, response } = setup();
    await ctx.toggleVoiceCapture(ctx.micBtn, assert.fail);
    events.capture.speechStarted = mode !== "silent";
    events.dataavailable({data:new Blob(["partial"])});
    if (mode === "error") events.error?.({ error: new Error("microphone lost") });
    else ctx.stopVoiceCapture(events.capture, mode === "silent" ? "manual" : "limit");
    response.resolve({ok:true,json:async () => ({text:"open calendar"})});
    await events.stop();
    assert.equal(events.request, undefined, mode);
    assert.ok(events.failure, mode);
  }
});

test("voice only auto-submits a new task, leaving drafts and attached files for review", async () => {
  for (const mode of ["new", "typing", "attachment"]) {
    const { ctx, events, response } = setup();
    ctx.pendingAttachedFiles = [];
    await events.click();
    events.dataavailable({data:new Blob(["audio"])});
    const pending = events.stop();
    if (mode === "typing") ctx.input.value = "private unsent draft";
    if (mode === "attachment") ctx.pendingAttachedFiles.push("report");
    response.resolve({ok:true,json:async () => ({text:"Sia, open calendar"})});
    await pending;
    assert.equal(Boolean(events.submitted), mode === "new", mode);
    assert.match(ctx.input.value, /open calendar/);
    if (mode === "typing") assert.match(ctx.input.value, /^private unsent draft/);
  }
});
