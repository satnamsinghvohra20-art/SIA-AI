const ELEVENLABS_TRANSCRIPTION_URL = "https://api.elevenlabs.io/v1/speech-to-text";
const OPENROUTER_TRANSCRIPTION_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
const OPENROUTER_TRANSCRIPTION_MODEL = "openai/whisper-large-v3-turbo";
const DEFAULT_TIMEOUT_MS = 15_000;

function needsPcTranscriptReview({ text, confidence, review }) {
  // Longer commands can lose the site name or second action even with a
  // moderate overall score. A recognizer score is not a probability.
  const longerCommand = /\b(?:open|show|list|search|find|scroll|send|message|launch|play)\b/i.test(text)
    && text.trim().split(/\s+/, 5).length === 5;
  return review || confidence < (longerCommand ? 0.70 : 0.55);
}

function transcriptFrom(value) {
  return typeof value?.text === "string" ? value.text.trim() : "";
}

function summarizeTranscriptionFailures(failures) {
  if (!Array.isArray(failures)) return "";
  return failures.map((failure) => {
    const value = String(failure || "");
    const httpFailure = value.match(/^(ElevenLabs|OpenRouter) returned (\d{3})$/);
    if (httpFailure) return `${httpFailure[1]} HTTP ${httpFailure[2]}`;

    const emptyTranscript = value.match(/^(ElevenLabs|OpenRouter) returned an empty transcript$/);
    if (emptyTranscript) return `${emptyTranscript[1]} returned no transcript`;

    const requestFailure = value.match(/^(ElevenLabs|OpenRouter) request failed: (AbortError|TimeoutError|TypeError|Error)$/);
    if (requestFailure) return `${requestFailure[1]} request failed (${requestFailure[2]})`;
    return "";
  }).filter(Boolean).join("; ");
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
  signal,
}) {
  signal?.throwIfAborted();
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
  const providerSignal = () => {
    const deadline = AbortSignal.timeout(timeout);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  };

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
        signal: providerSignal(),
      });
      const result = await responseJson(response);
      signal?.throwIfAborted();
      const text = transcriptFrom(result);
      if (response.ok && text) return { ok: true, text, provider: "elevenlabs" };
      failures.push(`ElevenLabs returned ${response.status || "an empty transcript"}`);
    } catch (error) {
      signal?.throwIfAborted();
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
        signal: providerSignal(),
      });
      const result = await responseJson(response);
      signal?.throwIfAborted();
      const text = transcriptFrom(result);
      if (response.ok && text) return { ok: true, text, provider: "openrouter" };
      failures.push(`OpenRouter returned ${response.status || "an empty transcript"}`);
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(`OpenRouter request failed: ${error.name || "Error"}`);
    }
  }

  const failureSummary = summarizeTranscriptionFailures(failures);
  return {
    ok: false,
    status: 502,
    error: failureSummary
      ? `SIA could not transcribe this recording (${failureSummary}). Check the configured speech providers.`
      : "SIA could not transcribe this recording with the configured speech providers.",
    failures,
  };
}

module.exports = {
  needsPcTranscriptReview,
  transcribeAudio,
  summarizeTranscriptionFailures,
  OPENROUTER_TRANSCRIPTION_URL,
  OPENROUTER_TRANSCRIPTION_MODEL,
};
