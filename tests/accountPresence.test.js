const test = require("node:test");
const assert = require("node:assert/strict");
const { createPresence, deviceLabel, ONLINE_MS } = require("../server/accounts/presence");

test("session labels only use coarse browser and platform names", () => {
  for (const [ua, expected] of [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36 Edg/130.1", "Edge on Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64) Firefox/132.0", "Firefox on Linux"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) CriOS/123.0 Mobile/15E148 Safari/604.1", "Chrome on iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/17.0 Mobile/15E148 Safari/604.1", "Safari on iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/17.0 Safari/605.1.15", "Safari on macOS"],
    ["Mozilla/5.0 (Linux; Android 12; PrivateModel) SamsungBrowser/22 Chrome/99 Mobile Safari/537.36", "Samsung Internet on Android phone"],
    ["Mozilla/5.0 (Linux; Android 10; K) Chrome/112.0 Safari/537.36", "Chrome on Android"],
    ["Mozilla/5.0 (X11; CrOS x86_64) Chrome/135.0 Safari/537.36", "Chrome on ChromeOS"],
    ["private-token <script>alert(1)</script>", null],
    [undefined, null],
  ]) assert.equal(deviceLabel(ua), expected);
});

test("online state expires, ignores reordered visibility events and separates tabs and sessions", () => {
  let now = 100;
  const presence = createPresence(() => now);
  const send = (tab, sequence, visible) => presence.record("one", { tab, sequence, visible }, "Chrome on Windows");
  assert.equal(presence.current("one"), null);
  send("a", 1, true);
  send("b", 1, true);
  send("a", 3, false);
  assert.equal(presence.current("one").device, "Chrome on Windows");
  assert.equal(presence.current("two"), null);
  send("b", 2, false);
  send("a", 2, true);
  assert.equal(presence.current("one"), null);
  send("a", 4, true);
  now += ONLINE_MS - 1;
  assert.ok(presence.current("one"));
  send("a", 5, true);
  now++;
  presence.sweep();
  assert.ok(presence.current("one"));
  now += ONLINE_MS - 1;
  assert.equal(presence.current("one"), null);
});
