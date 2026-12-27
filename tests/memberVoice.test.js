const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function fixture() {
  const elements = {};
  const get = id => elements[id] ||= Object.assign(new EventTarget(), {
    value: "", dataset: {}, querySelector: () => get("submit"),
    showModal() { this.open = true; },
    close() { this.open = false; this.dispatchEvent(new Event("close")); },
  });
  const calls = [], mics = [], replies = [];
  const document = Object.assign(new EventTarget(), { getElementById: id => get(id.slice(6)) });
  const window = Object.assign(new EventTarget(), {
    SpeechRecognition: class {
      start() { mics.push(this); this.onstart(); }
      abort() { this.stopped = true; }
      result(transcript, isFinal = true) {
        this.onresult({ results: [Object.assign([{transcript}], {isFinal})] });
      }
    },
    speechSynthesis: { speak: part => replies.push(part), cancel() {} },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  });
  vm.runInNewContext(fs.readFileSync("client/voice-chat.js", "utf8"), {
    document, window, SpeechSynthesisUtterance: window.SpeechSynthesisUtterance,
    setTimeout: (fn, delay) => setTimeout(fn, delay).unref(), clearTimeout,
  });
  window.setupVoiceChat(async text => { calls.push(text); return "Hello"; });
  get("launch").onclick();
  return { calls, replies, mics, document, get };
}

test("voice begins on demand, sends a final transcript once and ignores late events", async () => {
  const { get, calls, mics, replies } = fixture();
  assert.equal(mics.length, 0);
  get("lang").value = "hi-IN";
  get("start").onclick();
  mics[0].result("partial", false);
  assert.deepEqual(calls, []);
  mics[0].result("question");
  mics[0].result("duplicate");
  assert.equal(mics[0].stopped, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["question"]);
  assert.equal(replies[0].lang, "hi-IN");
  get("end").onclick();
  replies[0].onend();
  assert.equal(get("panel").open, false);
  assert.equal(mics.length, 1);
});

test("denied permission offers keyboard input and hiding the tab cancels listening", () => {
  const { get, document, mics, calls } = fixture();
  get("start").onclick();
  mics[0].onerror({error:"not-allowed"});
  assert.equal(get("keyboard").hidden, false);
  get("start").onclick();
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(mics[1].stopped, true);
  mics[1].result("too late");
  assert.deepEqual(calls, []);
});
