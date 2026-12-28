const test = require("node:test");
const assert = require("node:assert/strict");

const browserBridge = require("../server/deviceControl/browserBridge");
const mobileBridge = require("../server/deviceControl/mobileBridge");
const mobile = require("../server/deviceControl/handlers/mobile");
const mobileUi = require("../server/deviceControl/handlers/mobileUiHelpers");
const screenReader = require("../server/deviceControl/handlers/screenReader");
const handlerPath = require.resolve("../server/deviceControl/handlers/whatsapp");

const originals = {
  browserIsConnected: browserBridge.isConnected,
  browserSendCommand: browserBridge.sendCommand,
  mobileIsConnected: mobileBridge.isDeviceConnected,
  mobileSendCommand: mobileBridge.sendCommand,
  mobileOpenUrl: mobile.openUrl,
  mobileOpenApp: mobile.openApp,
  mobileTypeText: mobile.typeText,
  mobileReadScreen: mobile.readScreen,
  mobileTapLabel: mobileUi.tapLabel,
  mobileSleep: mobileUi.sleep,
  readScreenMessages: screenReader.readScreenMessages,
};

function loadHandler(stubs = {}) {
  Object.assign(browserBridge, {
    isConnected: () => false,
    sendCommand: async () => ({ sent: true, verified: true }),
    ...stubs.browserBridge,
  });
  Object.assign(mobileBridge, {
    isDeviceConnected: () => false,
    sendCommand: async () => ({ ok: true }),
    ...stubs.mobileBridge,
  });
  Object.assign(mobile, {
    openUrl: async () => ({}), openApp: async () => ({}), typeText: async () => ({}),
    readScreen: async () => ({ screen: "" }), ...stubs.mobile,
  });
  Object.assign(mobileUi, { tapLabel: async () => ({}), sleep: async () => {}, ...stubs.mobileUi });
  Object.assign(screenReader, { readScreenMessages: async () => ({ messages: "safe mock" }), ...stubs.screenReader });
  delete require.cache[handlerPath];
  return require(handlerPath);
}

function restore() {
  Object.assign(browserBridge, { isConnected: originals.browserIsConnected, sendCommand: originals.browserSendCommand });
  Object.assign(mobileBridge, { isDeviceConnected: originals.mobileIsConnected, sendCommand: originals.mobileSendCommand });
  Object.assign(mobile, {
    openUrl: originals.mobileOpenUrl, openApp: originals.mobileOpenApp, typeText: originals.mobileTypeText,
    readScreen: originals.mobileReadScreen,
  });
  Object.assign(mobileUi, { tapLabel: originals.mobileTapLabel, sleep: originals.mobileSleep });
  Object.assign(screenReader, { readScreenMessages: originals.readScreenMessages });
  delete require.cache[handlerPath];
}

test("WhatsApp Web sends only through the paired browser and verifies the send", async (t) => {
  const calls = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    browserBridge: {
      isConnected: (sessionId) => sessionId === "test-session",
      sendCommand: async (...args) => { calls.push(args); return { sent: true, verified: true, reusedTab: true }; },
    },
  });
  const result = await sendWhatsappMessage({ to: "Anuj", message: "Hello there" }, { sessionId: "test-session" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ["test-session", "send_whatsapp", { to: "Anuj", message: "Hello there" }]);
  assert.equal(result.status, "sent");
  assert.equal(result.verified, true);
  assert.equal(result.reusedTab, true);
});

test("WhatsApp normalizes Indian local numbers and international dial strings before dispatch", async (t) => {
  const calls = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    browserBridge: {
      isConnected: () => true,
      sendCommand: async (...args) => { calls.push(args); return { sent: true, verified: true }; },
    },
  });
  for (const [to, expected] of [
    ["9876543210", "919876543210"],
    ["09876543210", "919876543210"],
    ["+91 98765 43210", "919876543210"],
    ["+91 98765‑43210", "919876543210"],
    ["＋９１ ９８７６５ ４３２１０", "919876543210"],
    ["0091 98765 43210", "919876543210"],
    ["12125551234", "12125551234"],
  ]) {
    await sendWhatsappMessage({ to, message: "Fixture only" }, { sessionId: "number-normalization-test" });
    assert.equal(calls.at(-1)[2].number, expected, to);
  }
});

test("WhatsApp keeps an already resolved country code and refuses conflicting numbers", async (t) => {
  const calls = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    browserBridge: {
      isConnected: () => true,
      sendCommand: async (_id, _type, params) => { calls.push(params.number); return { sent: true, verified: true }; },
    },
  });
  const send = (to, number) => sendWhatsappMessage({ to, number, message: "Fixture only" }, { sessionId: "exact" });
  await send("+65 6123 4567", "6561234567");
  await send("Saved recipient", "6561234567");
  await send("0065 6123 4567");
  await send("9876543210", "919876543210");
  await assert.rejects(send("+1 202 555 0123", "12025550124"), /different|conflict/i);
  await assert.rejects(send("+0012025550123"), /country code/i);
  assert.deepEqual(calls, ["6561234567", "6561234567", "6561234567", "919876543210"]);
});

test("WhatsApp rejects a malformed explicit number instead of treating it as a contact name", async (t) => {
  const calls = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    browserBridge: {
      isConnected: () => true,
      sendCommand: async (...args) => { calls.push(args); return { sent: true, verified: true }; },
    },
  });
  await assert.rejects(
    sendWhatsappMessage({ to: "Anuj", number: "not-a-number", message: "Fixture only" }, { sessionId: "bad-explicit-number-test" }),
    /complete WhatsApp phone number/i,
  );
  assert.equal(calls.length, 0);
});

test("WhatsApp does not treat an ambiguous local number as a contact name", async (t) => {
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler();
  await assert.rejects(
    sendWhatsappMessage({ to: "1234567890", message: "Fixture only" }, { sessionId: "ambiguous-number-test" }),
    /complete WhatsApp phone number with its country code/i,
  );
});

test("WhatsApp reports failure when the browser cannot verify a message", async (t) => {
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    browserBridge: { isConnected: () => true, sendCommand: async () => ({ sent: false, verified: false }) },
  });
  await assert.rejects(
    sendWhatsappMessage({ to: "Anuj", message: "Hello" }, { sessionId: "test-session" }),
    /could not verify the WhatsApp message as sent/,
  );
});

test("WhatsApp Android fallback opens a prefilled recipient link and verifies non-composer text", async (t) => {
  const opened = [];
  const taps = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    mobileBridge: { isDeviceConnected: () => true },
    mobile: {
      openUrl: async ({ url }) => { opened.push(url); },
      readScreen: async () => ({ screen: "SIA_SCREEN_V2\n[20,30] (editable)\n[50,60] Hello Anuj" }),
    },
    mobileUi: { tapLabel: async (_context, labels, options) => {
      options.checkScreen("SIA_SCREEN_V2\n[20,30] (editable) Hello Anuj");
      taps.push(labels);
    }, sleep: async () => {} },
  });
  const result = await sendWhatsappMessage({ to: "+91 98765 43210", message: "Hello Anuj" }, { sessionId: "android-session" });
  assert.equal(opened[0], "https://wa.me/919876543210?text=Hello%20Anuj");
  assert.deepEqual(taps, [["Send"]]);
  assert.equal(result.method, "Android WhatsApp");
  assert.equal(result.verified, true);
});

test("WhatsApp Android does not confuse text left in the composer with a sent message", async (t) => {
  const taps = [];
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler({
    mobileBridge: { isDeviceConnected: () => true },
    mobile: {
      openUrl: async () => {},
      readScreen: async () => ({ screen: "SIA_SCREEN_V2\n[20,30] (editable) Hello Anuj" }),
    },
    mobileUi: { tapLabel: async (_context, labels, options) => {
      options.checkScreen("SIA_SCREEN_V2\n[20,30] (editable) Hello Anuj");
      taps.push(labels);
    }, sleep: async () => {} },
  });

  await assert.rejects(
    sendWhatsappMessage({ to: "+91 98765 43210", message: "Hello Anuj" }, { sessionId: "android-session" }),
    /outside the composer.*may or may not have sent/,
  );
  assert.deepEqual(taps, [["Send"]]);
});

test("Android WhatsApp checks the last draft and rejects a stale or partial message as a receipt", async t => {
  t.after(restore);
  let taps = 0;
  let draft = "Property update";
  let after = "Property update";
  const before = () => "SIA_SCREEN_V2\n[1,1] Property update\n[20,30] (editable) " + draft + "\n[50,60] (tappable) Send";
  const { sendWhatsappMessage } = loadHandler({
    mobileBridge: {
      isDeviceConnected: () => true,
      sendCommand: async (_session, action) => {
        if (action === "read_screen") return { screen: before() };
        assert.equal(action, "tap");
        taps++;
        return { tapped: true };
      },
    },
    mobile: { readScreen: async () => ({ screen: taps ? "SIA_SCREEN_V2\n[1,1] " + after : before() }) },
    mobileUi: { tapLabel: originals.mobileTapLabel, sleep: async () => {} },
  });
  const submit = () => sendWhatsappMessage({ to: "+91 98765 43210", message: "Property update" }, { sessionId: "android-session" });
  await assert.rejects(submit(), /check the chat before retrying/i);
  assert.equal(taps, 1);
  taps = 0;
  after = "Property update tomorrow";
  await assert.rejects(submit(), /check the chat before retrying/i);
  assert.equal(taps, 1);
  taps = 0;
  draft = "Different message";
  await assert.rejects(submit(), /draft/i);
  assert.equal(taps, 0);
});

test("WhatsApp does not claim delivery without a connected companion", async (t) => {
  t.after(restore);
  const { sendWhatsappMessage } = loadHandler();
  await assert.rejects(
    sendWhatsappMessage({ to: "Anuj", message: "Hello" }, { sessionId: "no-companion" }),
    /no companion is connected/,
  );
  await assert.rejects(sendWhatsappMessage({ to: "Anuj", message: " " }), /Message text is required/);
});

test("WhatsApp message reading delegates to the screen reader", async (t) => {
  t.after(restore);
  const { readWhatsappMessages } = loadHandler({
    screenReader: { readScreenMessages: async ({ targetApp, question }) => ({ targetApp, question }) },
  });
  const result = await readWhatsappMessages({ question: "What did Anuj say?" });
  assert.deepEqual(result, { targetApp: "whatsapp", question: "What did Anuj say?" });
});
