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
