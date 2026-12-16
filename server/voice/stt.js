const fs = require("fs");

const GROQ_TRANSCRIPTION_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const OPENAI_TRANSCRIPTION_URL = "https://api.openai.com/v1/audio/transcriptions";
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Transcribe a recorded WAV file. Groq is tried first for speed; OpenAI is
 * tried independently when configured and Groq is unavailable or times out.
 * Provider response bodies are never included in thrown errors.
 */
async function transcribe(wavFilePath, {
  groqKey = process.env.GROQ_API_KEY,
  openaiKey = process.env.OPENAI_API_KEY,
  fetchImpl = globalThis.fetch,
  readFile = fs.readFileSync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!groqKey && !openaiKey) {
    throw new Error(
      "No speech-to-text provider configured. Set GROQ_API_KEY (fast, recommended) or OPENAI_API_KEY in .env."
    );
  }
  if (typeof fetchImpl !== "function") throw new Error("Speech transcription is unavailable in this runtime.");

  let audio;
  try {
    audio = readFile(wavFilePath);
  } catch {
    const error = new Error("Could not read the recorded audio file.");
    error.code = "VOICE_AUDIO_READ_FAILED";
    throw error;
  }
  if (!Buffer.isBuffer(audio) || audio.length === 0) {
    const error = new Error("The recorded audio file is empty or invalid.");
    error.code = "VOICE_AUDIO_INVALID";
    throw error;
  }

  const timeout = Number.isFinite(timeoutMs)
    ? Math.max(1, Math.min(60_000, Math.floor(timeoutMs)))
    : DEFAULT_TIMEOUT_MS;
  const providers = [
    groqKey && { name: "Groq", key: groqKey, model: "whisper-large-v3-turbo", url: GROQ_TRANSCRIPTION_URL },
    openaiKey && { name: "OpenAI", key: openaiKey, model: "whisper-1", url: OPENAI_TRANSCRIPTION_URL },
  ].filter(Boolean);
  const failures = [];

  for (const provider of providers) {
    try {
      const form = new FormData();
      form.append("file", new Blob([audio], { type: "audio/wav" }), "audio.wav");
      form.append("model", provider.model);
      const response = await fetchImpl(provider.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${provider.key}` },
        body: form,
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        failures.push(`${provider.name} returned HTTP ${response.status}`);
        continue;
      }
      const result = await response.json().catch(() => ({}));
      const transcript = typeof result?.text === "string" ? result.text.trim() : "";
      if (transcript) return transcript;
      failures.push(`${provider.name} returned no transcript`);
    } catch (error) {
      failures.push(`${provider.name} request failed (${error?.name || "Error"})`);
    }
  }

  const error = new Error("Speech transcription failed with the configured providers. Check provider access and try again.");
  error.code = "VOICE_TRANSCRIPTION_FAILED";
  error.failures = failures;
  throw error;
}

module.exports = { transcribe, GROQ_TRANSCRIPTION_URL, OPENAI_TRANSCRIPTION_URL };
