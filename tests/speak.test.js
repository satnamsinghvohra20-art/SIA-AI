const assert = require("node:assert/strict");
const test = require("node:test");
const { createSpeaker, playFile, speakLocally } = require("../server/voice/speak");

test("ElevenLabs speech plays its audio and always removes the temporary file", async () => {
  const calls = [];
  const speak = createSpeaker({
    env: { ELEVENLABS_API_KEY: "test-key", ELEVENLABS_VOICE_ID: "voice id" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(Buffer.from("mp3 bytes"), { status: 200 });
    },
    writeTemp: async (file, audio) => calls.push({ write: file, audio: audio.toString() }),
    play: async (file) => calls.push({ play: file }),
    deleteTemp: async (file) => calls.push({ delete: file }),
    logEvent: () => assert.fail("successful provider should not log a fallback"),
    tempDir: "C:/temp",
  });

  await speak("Hello there");

  assert.match(calls[0].url, /voice%20id/);
  assert.equal(calls[0].options.headers["xi-api-key"], "test-key");
  assert.equal(calls[0].options.signal.aborted, false);
  assert.equal(calls[1].audio, "mp3 bytes");
  assert.equal(calls[2].play, calls[1].write);
  assert.equal(calls[3].delete, calls[1].write);
});

test("provider failure falls back to local speech and hides provider response details", async () => {
  const events = [];
  const spoken = [];
  const speak = createSpeaker({
    env: { ELEVENLABS_API_KEY: "test-key" },
    fetchImpl: async () => new Response("private provider detail", { status: 429 }),
    speakLocal: async (text) => spoken.push(text),
    logEvent: (...event) => events.push(event),
  });

  await speak("Please continue");

  assert.deepEqual(spoken, ["Please continue"]);
  assert.equal(events[0][0], "voice.output");
  assert.equal(events[0][1].code, "TTS_PROVIDER_REJECTED");
  assert.doesNotMatch(JSON.stringify(events), /private provider detail|test-key/);
});

test("provider timeout falls back locally; blank utterances make no request", async () => {
  let requests = 0;
  const spoken = [];
  const speak = createSpeaker({
    env: { ELEVENLABS_API_KEY: "test-key" },
    timeoutMs: 5,
    fetchImpl: async (_url, { signal }) => {
      requests += 1;
      await new Promise((resolve, reject) => {
        // A mock has no open network socket to keep the abort timer alive.
        const guard = setTimeout(() => reject(new Error("missing abort")), 2000);
        signal.addEventListener("abort", () => { clearTimeout(guard); resolve(); }, { once: true });
      });
      assert.equal(signal.aborted, true);
      throw Object.assign(new Error("provider timeout"), { name: "AbortError" });
    },
    speakLocal: async (text) => spoken.push(text),
    logEvent: () => {},
  });

  await speak("   ");
  assert.equal(requests, 0);
  await speak("Fallback");
  assert.equal(requests, 1);
  assert.deepEqual(spoken, ["Fallback"]);
});

test("local speech errors are surfaced instead of silently reporting audio output", async () => {
  const failure = Object.assign(new Error("no local speech engine"), { code: "VOICE_OUTPUT_UNAVAILABLE" });
  const speak = createSpeaker({ env: {}, speakLocal: async () => { throw failure; } });
  await assert.rejects(speak("A reply"), (error) => error === failure);
});

test("Windows local speech passes user text as encoded data, not PowerShell source", async () => {
  let command;
  await speakLocally("Hi'; Remove-Item *", "win32", async (_cmd, args) => { command = args.at(-1); });
  assert.match(command, /FromBase64String\('/);
  assert.doesNotMatch(command, /Hi'; Remove-Item/);
});

test("Windows playback rejects if both available playback paths fail", async () => {
  let attempts = 0;
  await assert.rejects(
    playFile("C:/temp/a.mp3", "win32", async () => {
      attempts += 1;
      throw new Error("player unavailable");
    }),
    (error) => error.code === "VOICE_PLAYBACK_FAILED",
  );
  assert.equal(attempts, 2);
});
