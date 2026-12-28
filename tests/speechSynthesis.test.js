const test = require("node:test");
const assert = require("node:assert/strict");
const { synthesizeSpeech, ELEVENLABS_TTS_URL } = require("../server/voice/speechSynthesis");

test("speech synthesis returns generated audio and bounds text sent upstream", async () => {
  let request;
  const result = await synthesizeSpeech({
    text: "x".repeat(1100),
    voiceId: "voice_123",
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(Buffer.from([1, 2, 3]), { status: 200 });
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.audio, Buffer.from([1, 2, 3]));
  assert.equal(request.url, `${ELEVENLABS_TTS_URL}/voice_123?output_format=mp3_44100_128`);
  assert.equal(request.options.headers["xi-api-key"], "test-key");
  assert.equal(JSON.parse(request.options.body).text.length, 1000);
});

test("speech synthesis rejects missing credentials and invalid voice ids before network access", async () => {
  let requestCount = 0;
  const fetchImpl = async () => { requestCount += 1; };
  const missingKey = await synthesizeSpeech({ text: "hello", voiceId: "valid_voice", apiKey: "", fetchImpl });
  const invalidVoice = await synthesizeSpeech({ text: "hello", voiceId: "../secret", apiKey: "test-key", fetchImpl });

  assert.equal(missingKey.status, 503);
  assert.equal(invalidVoice.status, 400);
  assert.equal(requestCount, 0);
});

test("speech synthesis hides upstream errors and normalizes authentication and quota failures", async () => {
  const result = await synthesizeSpeech({
    text: "hello",
    voiceId: "valid_voice",
    apiKey: "test-key",
    fetchImpl: async () => Response.json({ detail: "private billing and account data" }, { status: 401 }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.doesNotMatch(result.error, /private billing|account data/);
});

test("speech synthesis converts provider timeouts into a safe retryable response", async () => {
  const result = await synthesizeSpeech({
    text: "hello",
    voiceId: "valid_voice",
    apiKey: "test-key",
    fetchImpl: async (_url, { signal }) => {
      assert.ok(signal);
      const error = new Error("provider host and internal diagnostic");
      error.name = "AbortError";
      throw error;
    },
  });

  assert.equal(result.status, 502);
  assert.doesNotMatch(result.error, /provider host|internal diagnostic/);
});
