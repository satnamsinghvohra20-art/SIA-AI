const test = require("node:test");
const assert = require("node:assert/strict");
const { parseWhatsAppMessageRequest } = require("../server/whatsappIntent");
const { startTask, confirmPending } = require("../server/deviceControl/agentLoop");
const browserBridge = require("../server/deviceControl/browserBridge");
const mobileBridge = require("../server/deviceControl/mobileBridge");

test("WhatsApp intent parser understands the compact request and clear multi-word names", () => {
  assert.deepEqual(parseWhatsAppMessageRequest("Send WhatsApp message anuj hello."), {
    recognized: true,
    to: "anuj",
    message: "hello.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest('Sia, send WhatsApp message "Anuj Singh": Hey bro.'), {
    recognized: true,
    to: "Anuj Singh",
    message: "Hey bro.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Open WhatsApp and send a message to anuj. Hello."), {
    recognized: true,
    to: "anuj",
    message: "Hello.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest('Open WhatsApp and message "Anuj Singh": Hey bro.'), {
    recognized: true,
    to: "Anuj Singh",
    message: "Hey bro.",
  });
  assert.equal(parseWhatsAppMessageRequest("send whatsapp message anuj").recognized, true);
  assert.match(parseWhatsAppMessageRequest("send whatsapp message anuj").error, /contact and message/i);
  assert.equal(parseWhatsAppMessageRequest("send whatsapp message anuj hello and open calculator").recognized, false);
  assert.deepEqual(parseWhatsAppMessageRequest("Would you send Anuj a WhatsApp message saying I am running late."), {
    recognized: true,
    to: "Anuj",
    message: "I am running late.",
  });
  assert.deepEqual(parseWhatsAppMessageRequest("Could you send Anuj a WhatsApp message?"), {
    recognized: true,
    error: "Please include the message you want sent to this WhatsApp contact.",
  });
  assert.equal(parseWhatsAppMessageRequest("tell me a short joke").recognized, false);
});

test("compact WhatsApp request pauses for approval, then reports only the verified send", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const browserCommands = [];
  browserBridge.isConnected = (sessionId) => sessionId === "whatsapp-intent-test";
  browserBridge.sendCommand = async (...args) => {
    browserCommands.push(args);
    return { sent: true, verified: true, reusedTab: true };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const first = await startTask({
    sessionId: "whatsapp-intent-test",
    instruction: "Send WhatsApp message anuj hello.",
  });
  assert.equal(first.status, "awaiting_confirmation");
  assert.equal(first.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(first.pendingConfirmation.params, { to: "anuj", message: "hello." });
  assert.equal(browserCommands.length, 0, "the message must not send before approval");

  const decision = {
    sessionId: "whatsapp-intent-test",
    taskId: first.taskId,
    confirmationId: first.pendingConfirmation.confirmationId,
    approved: true,
  };
  const [completed, duplicate] = await Promise.all([confirmPending(decision), confirmPending(decision)]);
  assert.match(duplicate.error, /isn't waiting/);
  assert.equal(completed.status, "done");
  assert.equal(completed.finalAnswer, "Confirmed the WhatsApp message to anuj was sent.");
  assert.deepEqual(browserCommands, [[
    "whatsapp-intent-test",
    "send_whatsapp",
    { to: "anuj", message: "hello." },
  ]]);
});

test("polite recipient-first WhatsApp request asks approval before sending", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  const commands = [];
  browserBridge.isConnected = (sessionId) => sessionId === "spoken-whatsapp-test";
  browserBridge.sendCommand = async (...args) => {
    commands.push(args);
    return { sent: true, verified: true, reusedTab: true };
  };
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const pending = await startTask({
    sessionId: "spoken-whatsapp-test",
    instruction: "Would you send Anuj a WhatsApp message saying I am running late.",
  });
  assert.equal(pending.status, "awaiting_confirmation");
  assert.deepEqual(pending.pendingConfirmation.params, { to: "Anuj", message: "I am running late." });
  assert.equal(commands.length, 0, "the message must not send before approval");

  const completed = await confirmPending({
    sessionId: "spoken-whatsapp-test",
    taskId: pending.taskId,
    confirmationId: pending.pendingConfirmation.confirmationId,
    approved: true,
  });
  assert.equal(completed.status, "done");
  assert.deepEqual(commands, [[
    "spoken-whatsapp-test",
    "send_whatsapp",
    { to: "Anuj", message: "I am running late." },
  ]]);
});

test("WhatsApp intent reports disconnected companion without invoking a model", async (t) => {
  const originalBrowserConnected = browserBridge.isConnected;
  const originalMobileConnected = mobileBridge.isDeviceConnected;
  browserBridge.isConnected = () => false;
  mobileBridge.isDeviceConnected = () => false;
  t.after(() => {
    browserBridge.isConnected = originalBrowserConnected;
    mobileBridge.isDeviceConnected = originalMobileConnected;
  });

  const result = await startTask({
    sessionId: "whatsapp-intent-disconnected",
    instruction: "Send WhatsApp message anuj hello.",
  });
  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /no browser or Android companion is connected/i);
});
