const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { runContinuousCapture } = require("../server/voice/voiceCapture");

test("continuous voice capture forwards speech directly without a wake phrase", async () => {
  let loop;
  let captureCount = 0;
  const utterances = [];

  loop = runContinuousCapture({
    captureAudio: async () => (++captureCount === 1 ? null : "spoken-task.wav"),
    onUtterance: async (audioFile) => {
      utterances.push(audioFile);
      loop.stop();
    },
    wait: async () => {},
  });

  await loop.done;
  assert.equal(captureCount, 2, "silence is ignored and capture immediately resumes");
  assert.deepEqual(utterances, ["spoken-task.wav"]);
});

test("continuous voice capture retries microphone failures and reports them", async () => {
  let loop;
  let captureCount = 0;
  const errors = [];
  const waits = [];

  loop = runContinuousCapture({
    captureAudio: async () => {
      captureCount += 1;
      if (captureCount === 1) throw new Error("temporary microphone failure");
      return "next-task.wav";
    },
    onUtterance: async () => loop.stop(),
    onError: (error) => errors.push(error.message),
    wait: async (duration) => waits.push(duration),
    retryDelayMs: 4000,
  });

  await loop.done;
  assert.deepEqual(errors, ["temporary microphone failure"]);
  assert.deepEqual(waits, [4000]);
  assert.equal(captureCount, 2);
});

test("standalone voice agent uses the direct continuous capture service", () => {
  const agent = fs.readFileSync(path.join(__dirname, "..", "server", "voice", "voiceAgent.js"), "utf8");
  const capture = fs.readFileSync(path.join(__dirname, "..", "server", "voice", "voiceCapture.js"), "utf8");
  assert.match(agent, /require\("\.\/voiceCapture"\)/);
  assert.match(agent, /onUtterance:/);
  assert.match(agent, /const classification = await classify\(cleanedText\)/);
  assert.doesNotMatch(agent, /DEVICE_VERBS|looksLikeDeviceCommand/);
  assert.doesNotMatch(capture, /Porcupine|PICOVOICE|wake.?word/i);

  const server = fs.readFileSync(path.join(__dirname, "..", "server", "index.js"), "utf8");
  assert.match(server, /const voiceClassification = !forceModel \? await classify\(text\) : null/);
  assert.doesNotMatch(server, /const DEVICE_VERBS =/);
});
