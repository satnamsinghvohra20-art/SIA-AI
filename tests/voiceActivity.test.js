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

test("initial speech is not learned as background noise", () => {
  const afterRoomNoise = voiceActivity.updateNoiseFloor(0.003, 0.001, 100);
  const afterImmediateSpeech = voiceActivity.updateNoiseFloor(afterRoomNoise, 0.008, 200);
  assert.ok(afterRoomNoise < 0.003);
  assert.equal(afterImmediateSpeech, afterRoomNoise);
  assert.equal(voiceActivity.isVoiceActive(0.008, afterImmediateSpeech), true);
  assert.equal(voiceActivity.updateNoiseFloor(afterRoomNoise, 0.001, 700), afterRoomNoise, "noise-floor learning ends after startup calibration");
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
  assert.ok(html.indexOf("voiceActivity.js?v=1.0.4") < html.indexOf('src="app.js?v='));
});

test("chat microphone explains automatic submission after speech", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
  assert.match(html, /id="mic-btn"[^>]*title="[^"]*automatically after you finish speaking/i);
  assert.doesNotMatch(html, /id="mic-btn"[^>]*title="[^"]*click again to transcribe/i);
});

test("live wake-word parser accepts common Sia transcription variants without waking on unrelated speech", () => {
  assert.equal(voiceActivity.parseWakeCommand("Hey Sia, open calculator"), "open calculator");
  assert.equal(voiceActivity.parseWakeCommand("Voice text OK Hello. Hello, hello."), "OK Hello. Hello, hello.");
  assert.equal(voiceActivity.parseWakeCommand("Hello, please open calculator"), null);
  assert.equal(voiceActivity.chooseWakeAlternative(["Open calculator", "Sia, open calculator"]), "Sia, open calculator");
  assert.equal(voiceActivity.chooseWakeAlternative(["Open calculator", "Bring up the calculator"]), "Open calculator");
});

test("Live Voice accepts natural follow-up turns after the wake word is used", () => {
  assert.equal(voiceActivity.parseLiveCommand("Sia, open the meeting notes"), "open the meeting notes");
  assert.equal(voiceActivity.parseLiveCommand("Also summarize the action items", true), "Also summarize the action items");
  assert.equal(voiceActivity.parseLiveCommand("Also summarize the action items", false), null);
});

test("voice replies default to natural TTS and request microphone echo cancellation", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
  assert.ok(app.includes('const VOICE_PROFILE_VERSION = "natural-conversation-v1"'));
  assert.ok(app.includes('? (localStorage.getItem("sia_voice_engine") || "elevenlabs")'));
  assert.ok(app.includes(': true;'));
  assert.ok(app.includes('localStorage.setItem(VOICE_PROFILE_VERSION_KEY, VOICE_PROFILE_VERSION)'));
  assert.ok(app.includes("echoCancellation: true, noiseSuppression: true, autoGainControl: true"));
  assert.ok(app.includes("const LIVE_FOLLOWUP_WINDOW_MS = 90_000"));
  assert.ok(app.includes("const LIVE_FINAL_PAUSE_MS = 450"));
  assert.ok(app.includes("const LIVE_INTERIM_PAUSE_MS = 1_000"));
  assert.ok(app.includes("const LIVE_SILENCE_END_MS = 850"));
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
