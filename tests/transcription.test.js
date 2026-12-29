const test = require("node:test");
const assert = require("node:assert/strict");
const {
  needsPcTranscriptReview,
  transcribeAudio,
  summarizeTranscriptionFailures,
  OPENROUTER_TRANSCRIPTION_MODEL,
  OPENROUTER_TRANSCRIPTION_URL,
} = require("../server/voice/transcription");

const audioBuffer = Buffer.from("synthetic audio payload");

test("uncertain longer PC commands require review before automatic execution", () => {
  for (const [text, confidence, review, expected] of [
    ["Show system information", 0.60, false, false],
    ["Tell me a short joke", 0.65, false, false],
    ["Show system information that was running apps", 0.66, false, true],
    ["Open you too vain search for music", 0.64, false, true],
    ["Open Wikipedia then scroll down", 0.69, false, true],
    ["Open Wikipedia then scroll down", 0.70, false, false],
    ["Open YouTube then search for music", 0.82, false, false],
    ["Open YouTube then search for music", 0.82, true, true],
  ]) {
    assert.equal(needsPcTranscriptReview({ text, confidence, review }), expected, text);
  }
});

test("a cancelled recording does not start a provider or retry it elsewhere", async () => {
  for (const alreadyCancelled of [true, false]) {
    const controller = new AbortController();
    let requests = 0;
    if (alreadyCancelled) controller.abort();
    await assert.rejects(transcribeAudio({
      buffer: audioBuffer,
      elevenLabsKey: "test",
      openRouterKey: "test",
      signal: controller.signal,
      fetchImpl: async (_url, { signal }) => {
        requests++;
        controller.abort();
        signal.throwIfAborted();
        return Response.json({ text: "late transcript" });
      },
    }), { name: "AbortError" });
    assert.equal(requests, alreadyCancelled ? 0 : 1);
  }
});

test("voice transcription falls back from an unavailable ElevenLabs key to OpenRouter", async () => {
  const requests = [];
  const result = await transcribeAudio({
    buffer: audioBuffer,
    mimeType: "audio/webm",
    extension: "webm",
    languageCode: "en",
    elevenLabsKey: "test-elevenlabs-key",
    openRouterKey: "test-openrouter-key",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).includes("elevenlabs")) {
        return Response.json({ detail: { message: "private provider detail" } }, { status: 401 });
      }
      return Response.json({ text: "open calculator" });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.text, "open calculator");
  assert.equal(result.provider, "openrouter");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, OPENROUTER_TRANSCRIPTION_URL);
  assert.equal(requests[1].options.headers.Authorization, "Bearer test-openrouter-key");
  assert.equal(requests[1].options.body.get("model"), OPENROUTER_TRANSCRIPTION_MODEL);
  assert.equal(requests[1].options.body.get("language"), "en");
  assert.equal(requests[1].options.body.get("file").type, "audio/webm");
});

test("successful ElevenLabs transcription avoids a second provider request", async () => {
  let requestCount = 0;
  const result = await transcribeAudio({
    buffer: audioBuffer,
    elevenLabsKey: "test-elevenlabs-key",
    openRouterKey: "test-openrouter-key",
    fetchImpl: async () => {
      requestCount += 1;
      return Response.json({ text: "recognized words" });
    },
  });

  assert.deepEqual({ ok: result.ok, text: result.text, provider: result.provider }, {
    ok: true,
    text: "recognized words",
    provider: "elevenlabs",
  });
  assert.equal(requestCount, 1);
});

test("OpenRouter receives a fresh timeout after ElevenLabs times out", async () => {
  const signals = [];
  let requests = 0;
  const result = await transcribeAudio({
    buffer: audioBuffer,
    timeoutMs: 20,
    elevenLabsKey: "test-elevenlabs-key",
    openRouterKey: "test-openrouter-key",
    fetchImpl: async (_url, options) => {
      requests += 1;
      signals.push(options.signal);
      if (requests === 1) {
        return new Promise((_resolve, reject) => {
          const guard = setTimeout(() => reject(new Error("missing abort")), 2000);
          options.signal.addEventListener("abort", () => {
            clearTimeout(guard);
            reject(Object.assign(new Error("provider timeout"), { name: "AbortError" }));
          }, { once: true });
        });
      }
      if (options.signal.aborted) {
        throw Object.assign(new Error("fallback already timed out"), { name: "AbortError" });
      }
      return Response.json({ text: "recognized by fallback" });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.provider, "openrouter");
  assert.equal(result.text, "recognized by fallback");
  assert.equal(requests, 2);
  assert.notStrictEqual(signals[0], signals[1]);
  assert.equal(signals[1].aborted, false);
});

test("Hindi language selection reaches OpenRouter transcription fallback", async () => {
  let language = null;
  const result = await transcribeAudio({
    buffer: audioBuffer,
    languageCode: "hi",
    elevenLabsKey: "",
    openRouterKey: "test-openrouter-key",
    fetchImpl: async (_url, options) => {
      language = options.body.get("language");
      return Response.json({ text: "कैलकुलेटर खोलो" });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.text, "कैलकुलेटर खोलो");
  assert.equal(language, "hi");
});

test("transcription reports missing providers and hides upstream error details", async () => {
  const missing = await transcribeAudio({ buffer: audioBuffer, elevenLabsKey: "", openRouterKey: "" });
  assert.equal(missing.status, 503);

  const failed = await transcribeAudio({
    buffer: audioBuffer,
    elevenLabsKey: "test-elevenlabs-key",
    openRouterKey: "test-openrouter-key",
    fetchImpl: async () => Response.json({ message: "private billing details" }, { status: 402 }),
  });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(failed.error, /private billing details/);
  assert.match(failed.error, /ElevenLabs HTTP 402/);
  assert.match(failed.error, /OpenRouter HTTP 402/);
  assert.equal(summarizeTranscriptionFailures([
    "ElevenLabs returned 401",
    "OpenRouter request failed: TimeoutError",
    "provider returned private credentials",
  ]), "ElevenLabs HTTP 401; OpenRouter request failed (TimeoutError)");
});
