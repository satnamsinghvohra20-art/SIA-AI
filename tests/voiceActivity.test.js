const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const voiceActivity = require("../client/voiceActivity");

test("voice activity detects quieter speech while retaining an adaptive noise floor", () => {
  assert.ok(Math.abs(voiceActivity.getThreshold(0.003) - 0.0045) < 1e-12);
  assert.equal(voiceActivity.isVoiceActive(0.005, 0.003), true);
  assert.equal(voiceActivity.isVoiceActive(0.002, 0.003), false);
  assert.equal(voiceActivity.isVoiceActive(0.008, 0.006), false);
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
  assert.ok(html.indexOf("voiceActivity.js?v=1.0.2") < html.indexOf('src="app.js?v='));
});

test("live wake-word parser accepts common Sia transcription variants without waking on unrelated speech", () => {
  assert.equal(voiceActivity.parseWakeCommand("Hey Sia, open calculator"), "open calculator");
  assert.equal(voiceActivity.parseWakeCommand("Voice text OK Hello. Hello, hello."), "OK Hello. Hello, hello.");
  assert.equal(voiceActivity.parseWakeCommand("Hello, please open calculator"), null);
  assert.equal(voiceActivity.chooseWakeAlternative(["Open calculator", "Sia, open calculator"]), "Sia, open calculator");
  assert.equal(voiceActivity.chooseWakeAlternative(["Open calculator", "Bring up the calculator"]), "Open calculator");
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
});
