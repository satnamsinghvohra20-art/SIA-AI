const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { launchDesktopCompanion } = require("../scripts/startDesktopCompanion");

test("desktop companion startup uses the saved local pairing and system certificates", () => {
  let call;
  let detachedChild = false;
  const repoRoot = path.resolve("test-sia-root");
  const child = { unref() { detachedChild = true; } };

  launchDesktopCompanion({
    repoRoot,
    nodePath: "node-test",
    spawnProcess: (...args) => { call = args; return child; },
  });

  assert.equal(call[0], "node-test");
  assert.deepEqual(call[1], ["--use-system-ca", path.join(repoRoot, "desktop-companion", "agent.js")]);
  assert.equal(call[2].cwd, repoRoot);
  assert.equal(call[2].detached, true);
  assert.equal(call[2].windowsHide, true);
  assert.equal(call[2].stdio, "ignore");
  assert.equal(detachedChild, true);
});
