const assert = require("node:assert/strict");
const test = require("node:test");
const {
  transcribe,
  GROQ_TRANSCRIPTION_URL,
  OPENAI_TRANSCRIPTION_URL,
} = require("../server/voice/stt");

const wav = Buffer.from("test wav audio");

test("standalone transcription prefers Groq and sends a WAV file with the expected model", async () => {
  let request;
  const transcript = await transcribe("capture.wav", {
    groqKey: "groq-test-key",
    openaiKey: "openai-test-key",
    readFile: () => wav,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return Response.json({ text: "  open Calculator  " });
    },
  });

  assert.equal(transcript, "open Calculator");
  assert.equal(request.url, GROQ_TRANSCRIPTION_URL);
  assert.equal(request.options.headers.Authorization, "Bearer groq-test-key");
  assert.equal(request.options.body.get("model"), "whisper-large-v3-turbo");
  assert.equal(request.options.body.get("file").type, "audio/wav");
  assert.equal(request.options.signal.aborted, false);
});

test("standalone transcription uses OpenAI when it is the only configured provider", async () => {
  let request;
  const transcript = await transcribe("capture.wav", {
    groqKey: "",
    openaiKey: "openai-test-key",
    readFile: () => wav,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return Response.json({ text: "recognized by OpenAI" });
    },
  });

  assert.equal(transcript, "recognized by OpenAI");
  assert.equal(request.url, OPENAI_TRANSCRIPTION_URL);
  assert.equal(request.options.body.get("model"), "whisper-1");
});

test("standalone transcription falls back to OpenAI after a Groq HTTP error", async () => {
  const requests = [];
  const transcript = await transcribe("capture.wav", {
    groqKey: "groq-test-key",
    openaiKey: "openai-test-key",
    readFile: () => wav,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url === GROQ_TRANSCRIPTION_URL) return Response.json({ error: "private provider detail" }, { status: 503 });
      return Response.json({ text: "recognized by fallback" });
    },
  });

  assert.equal(transcript, "recognized by fallback");
  assert.deepEqual(requests.map(request => request.url), [GROQ_TRANSCRIPTION_URL, OPENAI_TRANSCRIPTION_URL]);
  assert.notStrictEqual(requests[0].options.signal, requests[1].options.signal);
});

test("standalone transcription gives OpenAI a fresh timeout after Groq times out", async () => {
  const signals = [];
  let requests = 0;
  const transcript = await transcribe("capture.wav", {
    groqKey: "groq-test-key",
    openaiKey: "openai-test-key",
    timeoutMs: 20,
    readFile: () => wav,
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
      if (options.signal.aborted) throw Object.assign(new Error("fallback signal was already aborted"), { name: "AbortError" });
      return Response.json({ text: "recognized after timeout" });
    },
  });

  assert.equal(transcript, "recognized after timeout");
  assert.equal(requests, 2);
  assert.notStrictEqual(signals[0], signals[1]);
  assert.equal(signals[1].aborted, false);
});

test("standalone transcription rejects missing keys and invalid audio before network access", async () => {
  let requests = 0;
  const fetchImpl = async () => { requests += 1; return Response.json({ text: "unused" }); };
  await assert.rejects(transcribe("capture.wav", { groqKey: "", openaiKey: "", fetchImpl }), /No speech-to-text provider configured/);
  await assert.rejects(transcribe("capture.wav", { groqKey: "groq-test-key", readFile: () => Buffer.alloc(0), fetchImpl }), /audio file is empty or invalid/i);
  await assert.rejects(transcribe("capture.wav", { groqKey: "groq-test-key", readFile: () => { throw new Error("private filesystem path"); }, fetchImpl }), /Could not read the recorded audio file/);
  assert.equal(requests, 0);
});

test("standalone transcription sanitizes errors when every provider fails", async () => {
  const error = await transcribe("capture.wav", {
    groqKey: "groq-test-key",
    openaiKey: "openai-test-key",
    readFile: () => wav,
    fetchImpl: async () => Response.json({ error: "private billing detail" }, { status: 401 }),
  }).then(() => null, failure => failure);

  assert.equal(error.code, "VOICE_TRANSCRIPTION_FAILED");
  assert.match(error.message, /configured providers/i);
  assert.doesNotMatch(error.message, /private billing detail|test-key/);
  assert.match(error.failures[0], /Groq returned HTTP 401/);
  assert.match(error.failures[1], /OpenAI returned HTTP 401/);
});
