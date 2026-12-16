const ELEVENLABS_TRANSCRIPTION_URL = "https://api.elevenlabs.io/v1/speech-to-text";
const OPENROUTER_TRANSCRIPTION_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
const OPENROUTER_TRANSCRIPTION_MODEL = "openai/whisper-large-v3-turbo";
const DEFAULT_TIMEOUT_MS = 15_000;

function transcriptFrom(value) {
  return typeof value?.text === "string" ? value.text.trim() : "";
}

async function responseJson(response) {
  return response.json().catch(() => ({}));
}

async function transcribeAudio({
  buffer,
  mimeType = "audio/webm",
  extension = "webm",
  languageCode = "",
  elevenLabsKey = process.env.ELEVENLABS_API_KEY,
  openRouterKey = process.env.OPENROUTER_API_KEY,
  fetchImpl = global.fetch,
  timeoutMs = 15000,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, status: 400, error: "Audio recording is empty or has an unsupported content type." };
  }
  if (!elevenLabsKey && !openRouterKey) {
    return { ok: false, status: 503, error: "Voice transcription is unavailable because SIA has no speech provider key configured." };
  }

  const timeout = Number.isFinite(timeoutMs)
    ? Math.max(1, Math.min(60_000, Math.floor(timeoutMs)))
    : DEFAULT_TIMEOUT_MS;
  const failures = [];

  if (elevenLabsKey) {
    try {
      const form = new FormData();
      form.append("file", new Blob([buffer], { type: mimeType }), `sia-voice.${extension}`);
      form.append("model_id", "scribe_v2");
      if (languageCode) form.append("language_code", languageCode);
      const response = await fetchImpl(ELEVENLABS_TRANSCRIPTION_URL, {
        method: "POST",
        headers: { "xi-api-key": elevenLabsKey },
        body: form,
        signal: AbortSignal.timeout(timeout),
      });
      const result = await responseJson(response);
      const text = transcriptFrom(result);
      if (response.ok && text) return { ok: true, text, provider: "elevenlabs" };
      failures.push(`ElevenLabs returned ${response.status || "an empty transcript"}`);
    } catch (error) {
      failures.push(`ElevenLabs request failed: ${error.name || "Error"}`);
    }
  }

  if (openRouterKey) {
    try {
      const form = new FormData();
      form.append("file", new Blob([buffer], { type: mimeType }), `sia-voice.${extension}`);
      form.append("model", OPENROUTER_TRANSCRIPTION_MODEL);
      if (languageCode) form.append("language", languageCode);
      const response = await fetchImpl(OPENROUTER_TRANSCRIPTION_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
          "X-OpenRouter-Title": "SIA",
        },
        body: form,
        signal: AbortSignal.timeout(timeout),
      });
      const result = await responseJson(response);
      const text = transcriptFrom(result);
      if (response.ok && text) return { ok: true, text, provider: "openrouter" };
      failures.push(`OpenRouter returned ${response.status || "an empty transcript"}`);
    } catch (error) {
      failures.push(`OpenRouter request failed: ${error.name || "Error"}`);
    }
  }

  return {
    ok: false,
    status: 502,
    error: "SIA could not transcribe this recording with the configured speech providers. Check provider access and try again.",
    failures,
  };
}

module.exports = {
  transcribeAudio,
  OPENROUTER_TRANSCRIPTION_URL,
  OPENROUTER_TRANSCRIPTION_MODEL,
};
