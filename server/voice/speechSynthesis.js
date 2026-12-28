const ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech";
const { logStructuredEvent } = require("../structuredLogger");

async function synthesizeSpeech({
  text,
  voiceId,
  apiKey = process.env.ELEVENLABS_API_KEY,
  fetchImpl = global.fetch,
  timeoutMs = 15000,
}) {
  if (typeof text !== "string" || !text.trim()) {
    return { ok: false, status: 400, error: "Text is required for voice output." };
  }
  if (typeof voiceId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(voiceId)) {
    return { ok: false, status: 400, error: "The selected voice is invalid." };
  }
  if (!apiKey) {
    return { ok: false, status: 503, error: "Voice output is unavailable because SIA has no speech provider key configured." };
  }

  try {
    const response = await fetchImpl(
      `${ELEVENLABS_TTS_URL}/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: text.slice(0, 1000),
          model_id: "eleven_turbo_v2_5",
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );

    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 || response.status === 402 || response.status === 429
        ? 503
        : 502;
      return {
        ok: false,
        status,
        error: status === 503
          ? "SIA voice output is unavailable. Check the configured speech provider credentials and account access."
          : "SIA could not generate voice output. Try again.",
      };
    }

    return { ok: true, audio: Buffer.from(await response.arrayBuffer()) };
  } catch (error) {
    logStructuredEvent("voice.output", { action: "synthesize", status: "failed", code: error?.code || "SPEECH_SYNTHESIS_FAILED" });
    return { ok: false, status: 502, error: "SIA could not reach the speech provider. Try again." };
  }
}

module.exports = { synthesizeSpeech, ELEVENLABS_TTS_URL };
