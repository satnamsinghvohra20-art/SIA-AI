const assert = require("node:assert/strict");
const fs = require("node:fs");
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

test("second-PC instructions include setup prerequisites and separate browser access", () => {
  const guide = fs.readFileSync(path.join(__dirname, "../docs/SECOND_PC_SETUP.md"), "utf8");
  const installer = fs.readFileSync(path.join(__dirname, "../scripts/installSecondPc.ps1"), "utf8");
  const client = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");

  assert.match(guide, /Node\.js \*\*22\.15\.0 or newer\*\*/);
  assert.match(guide, /scripts\/installSecondPc\.ps1/);
  assert.match(guide, /one-time command/);
  assert.match(guide, /browser extension separately/);
  assert.match(guide, /Do not copy `\.env` or provider API keys/);
  assert.match(installer, /LOCALAPPDATA/);
  assert.match(installer, /22\.15\.0/);
  assert.match(installer, /npmCommand\.Source ci --omit=dev/);
  assert.match(installer, /Pair this PC/);
  assert.match(installer, /https:\/\/sia-production-b745073e\.up\.railway\.app/);
  assert.match(client, /computer you want SIA to control/);
});
