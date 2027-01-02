const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { PassThrough } = require("node:stream");
const { startListening, recordUntilSilence, runContinuousCapture, rms } = require("../server/voice/voiceCapture");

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

test("continuous voice capture rejects invalid dependencies", () => {
  assert.throws(() => runContinuousCapture({ captureAudio: null, onUtterance: () => {} }), /requires captureAudio and onUtterance/);
  assert.throws(() => runContinuousCapture({ captureAudio: () => "file.wav", onUtterance: null }), /requires captureAudio and onUtterance/);
});

test("PCM level calculation handles empty and partial sample buffers", () => {
  assert.equal(rms(Buffer.alloc(0)), 0);
  assert.equal(rms(Buffer.from([0xff])), 0);
  const speech = Buffer.alloc(8);
  speech.writeInt16LE(1200, 0);
  speech.writeInt16LE(-1200, 2);
  speech.writeInt16LE(1200, 4);
  speech.writeInt16LE(-1200, 6);
  assert.equal(rms(speech), 1200);
});

test("microphone recorder stops after speech is followed by the configured silence", async (t) => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-test-${Date.now()}-${Math.random()}.wav`);
  const input = new PassThrough();
  const time = [0, 100, 200, 1401];
  let stopCount = 0;
  const task = recordUntilSilence({
    outputFile,
    now: () => time.shift(),
    recorderFactory: () => ({
      record: (options) => {
        assert.deepEqual(options, { sampleRate: 16000, channels: 1, audioType: "wav" });
        return { stream: () => input, stop: () => { stopCount += 1; input.end(); } };
      },
    }),
  });
  t.after(async () => { await fs.promises.rm(outputFile, { force: true }); });

  const speech = Buffer.alloc(320);
  for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(1800, i);
  const silence = Buffer.alloc(320);
  setImmediate(() => {
    input.write(speech);
    input.write(silence);
    input.write(silence);
  });

  assert.equal(await task, outputFile);
  assert.equal(stopCount, 1);
  assert.ok((await fs.promises.stat(outputFile)).size > 0);
});

test("a split WAV header and silent samples don't trigger a voice request", async (t) => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-header-${Date.now()}-${Math.random()}.wav`);
  t.after(() => fs.promises.rm(outputFile, { force: true }));
  const input = new PassThrough();
  const task = recordUntilSilence({
    outputFile,
    recorderFactory: () => ({
      record: () => ({ stream: () => input, stop: () => input.end() }),
    }),
  });
  const wav = Buffer.alloc(44 + 320);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.write("data", 36);
  wav.writeUInt32LE(320, 40);
  input.write(wav.subarray(0, 8));
  input.write(wav.subarray(8, 42));
  input.end(wav.subarray(42));
  assert.equal(await task, null);
  await assert.rejects(fs.promises.stat(outputFile), { code: "ENOENT" });
});

test("microphone recorder stops at the maximum duration and removes empty recordings", async () => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-empty-${Date.now()}-${Math.random()}.wav`);
  const input = new PassThrough();
  const time = [0, 180001];
  let stopCount = 0;
  const task = recordUntilSilence({
    outputFile,
    now: () => time.shift(),
    recorderFactory: () => ({
      record: () => ({ stream: () => input, stop: () => { stopCount += 1; input.end(); } }),
    }),
  });
  setImmediate(() => input.write(Buffer.alloc(320)));

  assert.equal(await task, null);
  assert.equal(stopCount, 1);
  await assert.rejects(fs.promises.stat(outputFile), { code: "ENOENT" });
});

test("recorder stream errors reject, stop capture, and remove partial audio", async () => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-error-${Date.now()}-${Math.random()}.wav`);
  const input = new PassThrough();
  let stopCount = 0;
  const task = recordUntilSilence({
    outputFile,
    recorderFactory: () => ({
      record: () => ({ stream: () => input, stop: () => { stopCount += 1; input.destroy(); } }),
    }),
  });
  setImmediate(() => input.emit("error", new Error("microphone stream failed")));

  await assert.rejects(task, /microphone stream failed/);
  assert.equal(stopCount, 1);
  await assert.rejects(fs.promises.stat(outputFile), { code: "ENOENT" });
});

test("recorder initialization failures clean up the audio destination", async () => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-init-error-${Date.now()}-${Math.random()}.wav`);
  const task = recordUntilSilence({
    outputFile,
    recorderFactory: () => { throw new Error("audio recorder is missing"); },
  });
  await assert.rejects(task, /audio recorder is missing/);
  await assert.rejects(fs.promises.stat(outputFile), { code: "ENOENT" });
});

test("an already-closed output stream is cleaned up when recorder initialization fails", async () => {
  const outputFile = path.join(os.tmpdir(), `sia-vad-closed-${Date.now()}-${Math.random()}.wav`);
  const destination = new PassThrough();
  destination.destroy();
  const task = recordUntilSilence({
    outputFile,
    createWriteStream: () => destination,
    recorderFactory: () => { throw new Error("recorder setup failed"); },
  });
  await assert.rejects(task, /recorder setup failed/);
  await assert.rejects(fs.promises.stat(outputFile), { code: "ENOENT" });
});

test("startListening sends each captured utterance directly to its command handler", async () => {
  assert.throws(() => startListening(), /requires an onCommand function/);
  let loop;
  const utterances = [];
  const commands = [];
  loop = startListening({
    captureAudio: async () => "mic-command.wav",
    onUtterance: () => utterances.push("detected"),
    onCommand: async (file) => { commands.push(file); loop.stop(); },
    wait: async () => {},
  });

  await loop.done;
  assert.deepEqual(utterances, ["detected"]);
  assert.deepEqual(commands, ["mic-command.wav"]);
});

test("startListening forwards capture errors and retries", async () => {
  let loop;
  let attempts = 0;
  const errors = [];
  loop = startListening({
    captureAudio: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("microphone unavailable");
      return "next-utterance.wav";
    },
    onError: (error) => errors.push(error.message),
    onCommand: async () => loop.stop(),
    wait: async (delay) => assert.equal(delay, 4000),
  });

  await loop.done;
  assert.equal(attempts, 2);
  assert.deepEqual(errors, ["microphone unavailable"]);
});

test("standalone voice agent uses the direct continuous capture service", () => {
  const agent = fs.readFileSync(path.join(__dirname, "..", "server", "voice", "voiceAgent.js"), "utf8");
  const capture = fs.readFileSync(path.join(__dirname, "..", "server", "voice", "voiceCapture.js"), "utf8");
  assert.match(agent, /require\("\.\/voiceCapture"\)/);
  assert.match(agent, /onUtterance:/);
  assert.match(agent, /const classification = submission \? \{ category: "device_control" \} : await classifyText\(cleanedText\)/);
  assert.match(agent, /if \(require\.main === module\)/);
  assert.doesNotMatch(agent, /DEVICE_VERBS|looksLikeDeviceCommand/);
  assert.doesNotMatch(capture, /Porcupine|PICOVOICE|wake.?word/i);

  const server = fs.readFileSync(path.join(__dirname, "..", "server", "index.js"), "utf8");
  assert.match(server, /const whatsAppRequest = await resolveWhatsAppMessageRequest\(text, sid\)/);
  assert.match(server, /const voiceMemoryId = localAccounts \? sid : req\.memoryId;/);
  assert.match(server, /const fastResult = await tryFastDispatch\(text, \{ sessionId: sid, ownerId, playbackHistory: playbackHistory\(voiceMemoryId\) \}\)/);
  assert.match(server, /const voiceClassification = fastResult\.deferredForApproval[\s\S]*?: await classify\(text\)/);
  assert.doesNotMatch(server, /const DEVICE_VERBS =/);
});
