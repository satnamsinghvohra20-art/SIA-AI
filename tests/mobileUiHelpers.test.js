const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mobile = require("../server/deviceControl/handlers/mobile");
const ui = require("../server/deviceControl/handlers/mobileUiHelpers");

test("mobile UI helper parses coordinates and matches exact labels before partial ones", () => {
  const elements = ui.parseScreen("header\n[12,34] (tappable) Search\n[20,30] (editable) Draft text\n[50,60] Send message\n[0,0] not tappable");
  assert.deepEqual(elements, [
    { x: 12, y: 34, tappable: true, editable: false, label: "Search" },
    { x: 20, y: 30, tappable: false, editable: true, label: "Draft text" },
    { x: 50, y: 60, tappable: false, editable: false, label: "Send message" },
    { x: 0, y: 0, tappable: false, editable: false, label: "not tappable" },
  ]);
  assert.equal(ui.findByLabel(elements, ["message", "Search"]).label, "Search");
  assert.equal(ui.findByLabel(elements, ["send"]).label, "Send message");
  assert.equal(ui.findByLabel(elements, ["absent"]), undefined);
  assert.deepEqual(ui.parseScreen(null), []);
  assert.equal(ui.hasVisibleNonEditableText("[20,30] (editable) Sent text", "Sent text"), false);
  assert.equal(ui.hasVisibleNonEditableText("SIA_SCREEN_V2\n[20,30] (editable) Draft", "Draft"), false);
  assert.equal(ui.hasVisibleNonEditableText("SIA_SCREEN_V2\n[20,30] (editable) Draft\n[40,50] Sent text", "Sent text"), true);
  assert.equal(ui.hasVisibleNonEditableText("SIA_SCREEN_V2\n[20,30] (editable) Sent text", "Sent text"), false);
});

test("Android screen reader advertises the editability metadata used for send verification", () => {
  const service = fs.readFileSync(path.join(__dirname, "../android-companion/app/src/main/java/com/sia/companion/SiaAccessibilityService.kt"), "utf8");
  assert.match(service, /StringBuilder\("SIA_SCREEN_V2\\n"\)/);
  assert.match(service, /if \(node\.isEditable\) sb\.append\("\(editable\) "\)/);
});

test("mobile UI helper waits for a label, taps its coordinates, and reports missing labels", async (t) => {
  const originalRead = mobile.readScreen;
  const originalTap = mobile.tap;
  const tapped = [];
  let reads = 0;
  t.after(() => { mobile.readScreen = originalRead; mobile.tap = originalTap; });
  mobile.readScreen = async () => ({ screen: ++reads === 1 ? "loading" : "[18,29] (tappable) Send" });
  mobile.tap = async (coords) => { tapped.push(coords); };
  const context = { sessionId: "mobile-ui-test" };
  const match = await ui.waitForLabel(context, ["Send"], { attempts: 2, intervalMs: 0 });
  assert.deepEqual(match, { x: 18, y: 29, tappable: true, editable: false, label: "Send" });
  await ui.tapLabel(context, ["Send"], { attempts: 1, intervalMs: 0 });
  assert.deepEqual(tapped, [{ x: 18, y: 29, buttonText: "Send" }]);
  mobile.readScreen = async () => ({ screen: "[20,30] (editable) Maya\n[50,60] (tappable) Maya Kapoor\n[70,90] Private message" });
  await assert.rejects(ui.waitForLabel(context, ["Maya"], { exact: true, attempts: 1, intervalMs: 0 }), error =>
    /not find/i.test(error.message) && !/Maya|Private message/.test(error.message));
  mobile.readScreen = async () => ({ screen: "[20,30] (tappable) Maya\n[50,60] (tappable) Maya" });
  await assert.rejects(ui.waitForLabel(context, ["Maya"], { exact: true, attempts: 1 }), /multiple/i);
});
