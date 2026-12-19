const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const src = require("node:fs").readFileSync(require.resolve("../client/app.js"), "utf8");
function setup() {
  const readers = [], events = {}, response = Promise.withResolvers();
  const noop = () => {};
  const ctx = vm.createContext({
    pendingAttachedFiles: ["old"], renderFileChips: noop, Blob,
    deviceMicBtn: { disabled: false }, deviceRunBtn: { disabled: false },
    FileReader: class { readAsText(){ readers.push(this); } readAsDataURL(){ readers.push(this); } },
    window: { isSecureContext: true, setTimeout: noop },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    MediaRecorder: class { start(){} addEventListener(k, fn){ events[k] = fn; } },
    isSiaSpeaking: () => false, startVoiceActivityDetection: async () => true,
    setVoiceCaptureStatus: noop, stopVoiceCapture: noop, fetch: () => response.promise,
  });
  for (const [start,end] of [
    ["let activeVoiceCapture =", "const defaultMicPlaceholder"],
    ["async function toggleVoiceCapture(", "if (micBtn) {"],
    ["async function handleFiles(", "if (attachBtn && fileInput)"],
  ]) {
    const i = src.indexOf(start);
    vm.runInContext(src.slice(i, src.indexOf(end,i)),ctx);
  }
  return { ctx, readers, events, response };
}

test("a chat change drops attached, processing and unread files", async () => {
  const {ctx, readers, response} = setup();
  await ctx.handleFiles([{name:"a.txt",type:"text/plain"},{name:"b.png",type:"image/png"}]);
  const pending = readers.map(reader => reader.onload({target:{result:"data"}}));
  ctx.cancelConversationInputs();
  response.resolve({ok:true,json:async () => ({ok:true,file:"private"})});
  await Promise.all(pending);
  assert.equal(ctx.pendingAttachedFiles.length,0);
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
