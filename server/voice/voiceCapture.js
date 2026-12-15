const os = require("os");
const path = require("path");
const fs = require("fs");
const { logStructuredEvent } = require("../structuredLogger");

/**
 * CONTINUOUS SPEECH CAPTURE
 * ----------------------
 * Once this local service is explicitly started, voice activity detection
 * records each utterance until a short pause and passes it to stt.js. There
 * is no wake phrase or keyword gate.
 *
 * Requires (not bundled, add via npm install — see README voice section):
 *   npm install node-record-lpcm16
 * ...and `sox` (mac/linux: `brew install sox` / `apt install sox`) or
 * `arecord` (linux) on PATH for microphone capture.
 *
 * Audio is transcribed by the configured speech provider.
 */

const SAMPLE_RATE = 16000;
const SILENCE_RMS_THRESHOLD = 500; // tune for your mic/room
const SILENCE_STOP_MS = 1200;
const MAX_RECORD_MS = 12000;

function rms(buffer) {
  let sum = 0;
  const samples = buffer.length / 2;
  for (let i = 0; i < buffer.length; i += 2) {
    const sample = buffer.readInt16LE(i);
    sum += sample * sample;
  }
  return Math.sqrt(sum / Math.max(1, samples));
}

// Records until SILENCE_STOP_MS of quiet follows detected speech, or
// MAX_RECORD_MS is hit — whichever comes first.
function recordUntilSilence() {
  const record = require("node-record-lpcm16");
  const outFile = path.join(os.tmpdir(), `sia-cmd-${Date.now()}.wav`);
  const fileStream = fs.createWriteStream(outFile);

  return new Promise((resolve, reject) => {
    const recording = record.record({
      sampleRate: SAMPLE_RATE,
      channels: 1,
      audioType: "wav",
    });

    let heardSpeech = false;
    let silenceStart = null;
    const startedAt = Date.now();

    const stream = recording.stream();
    stream.on("error", reject);
    stream.pipe(fileStream);

    stream.on("data", (chunk) => {
      const level = rms(chunk);
      const now = Date.now();

      if (level > SILENCE_RMS_THRESHOLD) {
        heardSpeech = true;
        silenceStart = null;
      } else if (heardSpeech) {
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > SILENCE_STOP_MS) {
          recording.stop();
        }
      }

      if (now - startedAt > MAX_RECORD_MS) recording.stop();
    });

    fileStream.on("finish", () => resolve(heardSpeech ? outFile : null));
    stream.on("end", () => fileStream.end());
  });
}

function runContinuousCapture({ captureAudio = recordUntilSilence, onUtterance, onError = () => {}, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), retryDelayMs = 4000 } = {}) {
  if (typeof captureAudio !== "function" || typeof onUtterance !== "function") {
    throw new TypeError("Continuous capture requires captureAudio and onUtterance functions");
  }

  let running = true;
  const done = (async () => {
    while (running) {
      try {
        const audioFile = await captureAudio();
        if (!running) break;
        if (audioFile) await onUtterance(audioFile);
      } catch (err) {
        if (!running) break;
        onError(err);
        await wait(retryDelayMs);
      }
    }
  })();

  return {
    stop() { running = false; },
    done,
  };
}

// Starts local speech capture. Every detected utterance is delivered directly;
// callers do not need to wait for or recognize a wake phrase.
function startListening({ onUtterance, onCommand, onError } = {}) {
  if (typeof onCommand !== "function") throw new TypeError("startListening requires an onCommand function");
  logStructuredEvent("voice.continuous", { action: "vad", status: "listening" });
  return runContinuousCapture({
    captureAudio: recordUntilSilence,
    onUtterance: async (audioFile) => {
      if (typeof onUtterance === "function") onUtterance();
      await onCommand(audioFile);
    },
    onError: (err) => {
      logStructuredEvent("voice.continuous", { action: "capture", status: "failed", code: err?.code || "VOICE_CAPTURE_FAILED" });
      if (typeof onError === "function") onError(err);
    },
  });
}

module.exports = { startListening, recordUntilSilence, runContinuousCapture };
