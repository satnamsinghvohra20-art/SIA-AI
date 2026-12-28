const test = require("node:test");
const assert = require("node:assert/strict");

const mobileBridge = require("../server/deviceControl/mobileBridge");
const mobilePath = require.resolve("../server/deviceControl/handlers/mobile");
const callsPath = require.resolve("../server/deviceControl/handlers/calls");
const system = require("../server/deviceControl/handlers/system");
const mobileUi = require("../server/deviceControl/handlers/mobileUiHelpers");

const original = {
  sendCommand: mobileBridge.sendCommand,
  isConnected: mobileBridge.isDeviceConnected,
  openUrl: system.openUrl,
  mobileOpenUrl: require(mobilePath).openUrl,
  tapLabel: mobileUi.tapLabel,
};

function reload(modulePath) {
  delete require.cache[modulePath];
  return require(modulePath);
}

function restore() {
  mobileBridge.sendCommand = original.sendCommand;
  mobileBridge.isDeviceConnected = original.isConnected;
  system.openUrl = original.openUrl;
  mobileUi.tapLabel = original.tapLabel;
  delete require.cache[mobilePath];
  delete require.cache[callsPath];
}

test("mobile action handlers forward each command to the requested paired session", async (t) => {
  const sent = [];
  t.after(restore);
  mobileBridge.sendCommand = async (...args) => {
    sent.push(args);
    if (args[1] === "read_screen") return { screen: "SIA_SCREEN_V2\n[10,20] (tappable) Home" };
    return { ok: true, command: args[1] };
  };
  const mobile = reload(mobilePath);
  const context = { sessionId: "phone-session" };
  await mobile.tap({ x: 10, y: 20, buttonText: "Home" }, context);
  await mobile.swipe({ direction: "up" }, context);
  await mobile.typeText({ text: "hello" }, context);
  await mobile.openApp({ app: "Calendar" }, context);
  await mobile.pressKey({ key: "back" }, context);
  await mobile.readScreen({}, context);
  await mobile.notify({ text: "Done" }, context);
  await mobile.openUrl({ url: "https://example.com" }, context);
  assert.deepEqual(sent.map((args) => args[1]), ["read_screen", "tap", "swipe", "type", "open_app", "press_key", "read_screen", "notify", "open_url"]);
  assert.ok(sent.every((args) => args[0] === "phone-session"));
});

test("Android taps are rejected unless the live screen label and coordinates match", async (t) => {
  t.after(restore);
  const sent = [];
  mobileBridge.sendCommand = async (...args) => {
    sent.push(args);
    return { screen: "SIA_SCREEN_V2\n[100,200] (tappable) Send" };
  };
  const mobile = reload(mobilePath);
  const context = { sessionId: "phone-session" };
  await assert.rejects(
    mobile.tap({ x: 100, y: 200, buttonText: "Search" }, context),
    /no longer shows "Search" at the requested tap coordinates/
  );
  await assert.rejects(
    mobile.tap({ x: 400, y: 500, buttonText: "Send" }, context),
    /no longer shows "Send" at the requested tap coordinates/
  );
  assert.deepEqual(sent.map((args) => args[1]), ["read_screen", "read_screen"]);
});

test("mobile action handlers require session context", async (t) => {
  t.after(restore);
  const mobile = reload(mobilePath);
  for (const [action, params] of [
    [mobile.tap, { x: 1, y: 2 }], [mobile.swipe, {}], [mobile.typeText, { text: "x" }],
    [mobile.openApp, { app: "Calendar" }], [mobile.pressKey, { key: "back" }], [mobile.readScreen, {}],
    [mobile.notify, { text: "x" }], [mobile.openUrl, { url: "https://example.com" }],
  ]) {
    await assert.rejects(action(params, {}), /No session context/);
  }
});

test("phone calls prefer the paired phone and pass the call confirmation step", async (t) => {
  const calls = [];
  t.after(restore);
  mobileBridge.isDeviceConnected = (sessionId) => sessionId === "phone-session";
  const mobile = require(mobilePath);
  mobile.openUrl = async ({ url }) => { calls.push(["open", url]); };
  mobileUi.tapLabel = async (_context, labels) => { calls.push(["tap", labels]); };
  system.openUrl = async ({ url }) => { calls.push(["host", url]); };
  const { placeCall } = reload(callsPath);
  const result = await placeCall({ to: "+1 555 123 4567" }, { sessionId: "phone-session" });
  assert.deepEqual(calls, [["open", "tel:%2B1%20555%20123%204567"], ["tap", ["Call"]]]);
  assert.equal(result.method, "companion_phone_dialer");
});

test("phone calls use the host dialer when Android is not paired or fails", async (t) => {
  const hostCalls = [];
  t.after(restore);
  mobileBridge.isDeviceConnected = () => false;
  system.openUrl = async ({ url }) => { hostCalls.push(url); };
  const { placeCall } = reload(callsPath);
  const result = await placeCall({ to: "5551234567" }, {});
  assert.deepEqual(hostCalls, ["tel:5551234567"]);
  assert.equal(result.method, "host_system_dialer");

  mobileBridge.isDeviceConnected = () => true;
  const mobile = require(mobilePath);
  mobile.openUrl = async () => { throw new Error("phone disconnected"); };
  const fallback = await placeCall({ to: "5557654321" }, { sessionId: "phone-session" });
  assert.deepEqual(hostCalls, ["tel:5551234567", "tel:5557654321"]);
  assert.equal(fallback.method, "host_system_dialer");
  await assert.rejects(placeCall({}, {}), /to is required/);
});
