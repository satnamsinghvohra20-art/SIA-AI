const assert = require("node:assert/strict");
const test = require("node:test");
const { createVoiceCommandHandler, startVoiceAgent } = require("../server/voice/voiceAgent");

test("standalone voice device tasks save the transcript and confirmed result", async () => {
  const messages = [];
  const spoken = [];
  let instruction;
  let flushCount = 0;
  const handleCommand = createVoiceCommandHandler({
    transcribeAudio: async () => "Sia, open Calculator",
    speakText: async (text) => spoken.push(text),
    classifyText: async (text) => {
      assert.equal(text, "open Calculator");
      return { category: "device_control" };
    },
    deviceAgentImpl: {
      startTask: async (input) => {
        instruction = input.instruction;
        return { status: "done", finalAnswer: "Opened Calculator." };
      },
    },
    brainStore: {
      appendMessage: async (_session, role, content) => messages.push({ role, content }),
    },
    flushMemory: async () => { flushCount += 1; },
    routeImpl: async () => assert.fail("device tasks should not go through the chat model"),
    logEvent: () => {},
  });

  await handleCommand("simulated-audio.wav");

  assert.equal(instruction, "open Calculator");
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: "user", content: "Sia, open Calculator" },
    { role: "assistant", content: "Opened Calculator." },
  ]);
  assert.ok(spoken.includes("Opened Calculator."));
  assert.equal(flushCount, 1, "the completed voice turn should be flushed to configured persistent memory");
});

test("standalone voice approval pauses are saved and spoken without claiming completion", async () => {
  const messages = [];
  const spoken = [];
  const handleCommand = createVoiceCommandHandler({
    transcribeAudio: async () => "Send WhatsApp message Anuj hello",
    speakText: async (text) => spoken.push(text),
    classifyText: async () => ({ category: "device_control" }),
    deviceAgentImpl: {
      startTask: async () => ({
        status: "awaiting_confirmation",
        finalAnswer: null,
        pendingConfirmation: { action: "send_whatsapp_message" },
      }),
    },
    brainStore: {
      appendMessage: async (_session, role, content) => messages.push({ role, content }),
    },
    logEvent: () => {},
  });

  await handleCommand("simulated-audio.wav");

  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /waiting for your approval/i);
  assert.doesNotMatch(messages[1].content, /sent|completed/i);
  assert.equal(spoken.at(-1), messages[1].content);
});

test("standalone voice startup restores configured memory before listening", async () => {
  const calls = [];
  let options;
  await startVoiceAgent({
    initializeMemory: async () => calls.push("memory"),
    listen: async (captureOptions) => {
      calls.push("listen");
      options = captureOptions;
      return { stop() {} };
    },
  });

  assert.deepEqual(calls, ["memory", "listen"]);
  assert.equal(typeof options.onCommand, "function");
});

test("standalone voice answers and saves ordinary questions with recalled context", async () => {
  const messages = [];
  const spoken = [];
  let receivedContext;
  const handleCommand = createVoiceCommandHandler({
    transcribeAudio: async () => "Sia, tell me a short joke",
    speakText: async (text) => spoken.push(text),
    classifyText: async (text) => {
      assert.equal(text, "tell me a short joke");
      return { category: "general" };
    },
    brainStore: {
      getContextForModel: (_session, query) => {
        assert.equal(query, "tell me a short joke");
        return [{ role: "assistant", content: "The user likes short jokes." }];
      },
      appendMessage: async (_session, role, content) => messages.push({ role, content }),
    },
    routeImpl: async (request) => {
      receivedContext = request.history;
      return { answer: "Why did the calendar break up? It needed more dates." };
    },
    logEvent: () => {},
  });

  await handleCommand("simulated-audio.wav");

  assert.deepEqual(receivedContext, [{ role: "assistant", content: "The user likes short jokes." }]);
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: "user", content: "Sia, tell me a short joke" },
    { role: "assistant", content: "Why did the calendar break up? It needed more dates." },
  ]);
  assert.equal(spoken.at(-1), messages[1].content);
});

test("empty voice transcripts do not create a blank chat turn", async () => {
  const events = [];
  let appendCount = 0;
  const handleCommand = createVoiceCommandHandler({
    transcribeAudio: async () => "",
    brainStore: { appendMessage: async () => { appendCount += 1; } },
    logEvent: (name, details) => events.push({ name, details }),
  });

  await handleCommand("simulated-audio.wav");

  assert.equal(appendCount, 0);
  assert.deepEqual(events, [{ name: "voice.command", details: { action: "transcription", status: "empty" } }]);
});

test("voice service failures are saved and reported even if speech or database flush fails", async () => {
  const messages = [];
  const events = [];
  const handleCommand = createVoiceCommandHandler({
    transcribeAudio: async () => "Open my calendar",
    classifyText: async () => { throw Object.assign(new Error("private provider detail"), { code: "CLASSIFIER_UNAVAILABLE" }); },
    speakText: async () => { throw Object.assign(new Error("speaker unavailable"), { code: "TTS_UNAVAILABLE" }); },
    brainStore: {
      appendMessage: async (_session, role, content) => messages.push({ role, content }),
    },
    flushMemory: async () => { throw Object.assign(new Error("database detail"), { code: "DATABASE_DOWN" }); },
    logEvent: (name, details) => events.push({ name, details }),
  });

  await handleCommand("simulated-audio.wav");

  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /couldn't complete that request/i);
  assert.ok(events.some((event) => event.name === "voice.command" && event.details.code === "CLASSIFIER_UNAVAILABLE"));
  assert.ok(events.some((event) => event.name === "memory.persistence" && event.details.code === "DATABASE_DOWN"));
  assert.ok(events.some((event) => event.name === "voice.output" && event.details.code === "TTS_UNAVAILABLE"));
  assert.doesNotMatch(JSON.stringify(events), /private provider detail|database detail/);
});

test("standalone voice keeps listening after memory initialization fails and reports capture events", async () => {
  const events = [];
  let options;
  await startVoiceAgent({
    initializeMemory: async () => { throw Object.assign(new Error("database detail"), { code: "DATABASE_DOWN" }); },
    listen: async (captureOptions) => {
      options = captureOptions;
      return { stop() {} };
    },
    logEvent: (name, details) => events.push({ name, details }),
  });

  options.onUtterance();
  options.onError(Object.assign(new Error("microphone detail"), { code: "MIC_UNAVAILABLE" }));
  assert.ok(events.some((event) => event.name === "memory.persistence" && event.details.code === "DATABASE_DOWN"));
  assert.ok(events.some((event) => event.name === "voice.agent" && event.details.status === "online"));
  assert.ok(events.some((event) => event.name === "voice.agent" && event.details.status === "utterance_detected"));
  assert.ok(events.some((event) => event.name === "voice.agent" && event.details.code === "MIC_UNAVAILABLE"));
  assert.doesNotMatch(JSON.stringify(events), /database detail|microphone detail/);
});
