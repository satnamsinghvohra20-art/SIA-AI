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
const MAX_RECORD_MS = 180000;

function rms(buffer) {
  let sum = 0;
  const samples = Math.floor(buffer.length / 2);
  for (let i = 0; i + 1 < buffer.length; i += 2) {
    const sample = buffer.readInt16LE(i);
    sum += sample * sample;
  }
  return Math.sqrt(sum / Math.max(1, samples));
}

// Records until SILENCE_STOP_MS of quiet follows detected speech, or
// MAX_RECORD_MS is hit — whichever comes first.
function recordUntilSilence({
  recorderFactory = () => require("node-record-lpcm16"),
  createWriteStream = fs.createWriteStream,
  outputFile = null,
  now = Date.now,
} = {}) {
  const outFile = outputFile || path.join(os.tmpdir(), `sia-cmd-${now()}.wav`);
  const fileStream = createWriteStream(outFile);

  return new Promise((resolve, reject) => {
    let recording;
    let stream;
    let heardSpeech = false;
    let silenceStart = null;
    const startedAt = now();
    let settled = false;

    const stopRecording = () => {
      try { recording?.stop(); } catch (_) { /* preserve the original failure */ }
    };
    const removeOutput = (done) => {
      const remove = () => fs.promises.rm(outFile, { force: true }).catch(() => {}).finally(done);
      if (fileStream.closed) remove();
      else fileStream.once("close", remove);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      stopRecording();
      if (stream && !stream.destroyed) stream.destroy();
      if (!fileStream.destroyed) {
        fileStream.once("close", () => removeOutput(() => reject(error)));
        fileStream.destroy();
      } else {
        removeOutput(() => reject(error));
      }
    };

    fileStream.on("error", fail);
    try {
      recording = recorderFactory().record({
        sampleRate: SAMPLE_RATE,
        channels: 1,
        audioType: "wav",
      });
      stream = recording.stream();
    } catch (error) {
      fail(error);
      return;
    }
    stream.on("error", fail);
    stream.pipe(fileStream);

    stream.on("data", (chunk) => {
      const level = rms(chunk);
      const time = now();

      if (level > SILENCE_RMS_THRESHOLD) {
        heardSpeech = true;
        silenceStart = null;
      } else if (heardSpeech) {
        if (silenceStart === null) silenceStart = time;
        if (time - silenceStart > SILENCE_STOP_MS) {
          stopRecording();
        }
      }

      if (time - startedAt > MAX_RECORD_MS) stopRecording();
    });

    fileStream.on("finish", () => {
      if (settled) return;
      settled = true;
      if (heardSpeech) resolve(outFile);
      else removeOutput(() => resolve(null));
    });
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
function startListening({ onUtterance, onCommand, onError, captureAudio = recordUntilSilence, wait, retryDelayMs } = {}) {
  if (typeof onCommand !== "function") throw new TypeError("startListening requires an onCommand function");
  logStructuredEvent("voice.continuous", { action: "vad", status: "listening" });
  return runContinuousCapture({
    captureAudio,
    onUtterance: async (audioFile) => {
      if (typeof onUtterance === "function") onUtterance();
      await onCommand(audioFile);
    },
    onError: (err) => {
      logStructuredEvent("voice.continuous", { action: "capture", status: "failed", code: err?.code || "VOICE_CAPTURE_FAILED" });
      if (typeof onError === "function") onError(err);
    },
    wait,
    retryDelayMs,
  });
}

module.exports = { startListening, recordUntilSilence, runContinuousCapture, rms };
