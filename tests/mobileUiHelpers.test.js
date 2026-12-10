const test = require("node:test");
const assert = require("node:assert/strict");
const mobile = require("../server/deviceControl/handlers/mobile");
const ui = require("../server/deviceControl/handlers/mobileUiHelpers");

test("mobile UI helper parses coordinates and matches exact labels before partial ones", () => {
  const elements = ui.parseScreen("header\n[12,34] (tappable) Search\n[50,60] Send message\n[0,0] not tappable");
  assert.deepEqual(elements, [
    { x: 12, y: 34, tappable: true, label: "Search" },
    { x: 50, y: 60, tappable: false, label: "Send message" },
    { x: 0, y: 0, tappable: false, label: "not tappable" },
  ]);
  assert.equal(ui.findByLabel(elements, ["message", "Search"]).label, "Search");
  assert.equal(ui.findByLabel(elements, ["send"]).label, "Send message");
  assert.equal(ui.findByLabel(elements, ["absent"]), undefined);
  assert.deepEqual(ui.parseScreen(null), []);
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
  assert.deepEqual(match, { x: 18, y: 29, tappable: true, label: "Send" });
  await ui.tapLabel(context, ["Send"], { attempts: 1, intervalMs: 0 });
  assert.deepEqual(tapped, [{ x: 18, y: 29 }]);
  await assert.rejects(ui.waitForLabel(context, ["Missing"], { attempts: 1, intervalMs: 0 }), /What was actually visible:.*Send/);
});
