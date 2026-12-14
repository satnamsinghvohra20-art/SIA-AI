const test = require("node:test");
const assert = require("node:assert/strict");

const mobileBridge = require("../server/deviceControl/mobileBridge");
const mobile = require("../server/deviceControl/handlers/mobile");
const mobileUi = require("../server/deviceControl/handlers/mobileUiHelpers");
const handlerPath = require.resolve("../server/deviceControl/handlers/instagram");

const original = {
  isDeviceConnected: mobileBridge.isDeviceConnected,
  openUrl: mobile.openUrl,
  typeText: mobile.typeText,
  readScreen: mobile.readScreen,
  tapLabel: mobileUi.tapLabel,
  sleep: mobileUi.sleep,
};

function loadHandler({ screen = "" } = {}) {
  mobileBridge.isDeviceConnected = (sessionId) => sessionId === "paired-session";
  mobile.openUrl = async () => ({ ok: true });
  mobile.typeText = async () => ({ ok: true });
  mobile.readScreen = async () => ({ screen });
  mobileUi.tapLabel = async () => ({ x: 1, y: 2 });
  mobileUi.sleep = async () => {};
  delete require.cache[handlerPath];
  return require(handlerPath);
}

function restore() {
  mobileBridge.isDeviceConnected = original.isDeviceConnected;
  Object.assign(mobile, {
    openUrl: original.openUrl,
    typeText: original.typeText,
    readScreen: original.readScreen,
  });
  Object.assign(mobileUi, { tapLabel: original.tapLabel, sleep: original.sleep });
  delete require.cache[handlerPath];
}

test("Instagram DM success requires the sent text to appear on the paired phone", async (t) => {
  t.after(restore);
  const { sendInstagramMessage } = loadHandler({ screen: "SIA_SCREEN_V2\n[800,400] (tappable) Hello from SIA" });
  const result = await sendInstagramMessage(
    { username: "anuj", message: "Hello from SIA" },
    { sessionId: "paired-session" },
  );

  assert.equal(result.status, "sent");
  assert.equal(result.verified, true);
  assert.equal(result.method, "on-device Instagram");
});

test("Instagram DM does not claim success when the conversation cannot verify it", async (t) => {
  t.after(restore);
  const { sendInstagramMessage } = loadHandler({ screen: "SIA_SCREEN_V2\n[800,400] (editable) Hello from SIA" });

  await assert.rejects(
    sendInstagramMessage(
      { username: "anuj", message: "Hello from SIA" },
      { sessionId: "paired-session" },
    ),
    /may or may not have sent; check the phone before retrying/,
  );
});
