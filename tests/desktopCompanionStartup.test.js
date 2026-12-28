const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { launchDesktopCompanion } = require("../scripts/startDesktopCompanion");
const { buildAgentArguments } = require("../scripts/runDesktopCompanion");
const { getSystemCaArgs, supportsSystemCa } = require("../scripts/desktopCompanionNodeArgs");
const { installStartupAfterPairing } = require("../desktop-companion/installStartupAfterPairing");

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

test("desktop action handlers receive explicit local companion context", () => {
  const agentSource = fs.readFileSync(path.join(__dirname, "..", "desktop-companion", "agent.js"), "utf8");
  assert.match(agentSource, /isDesktopCompanion:\s*true/);
  assert.match(agentSource, /platform:\s*os\.platform\(\)/);
});

test("system CA option is selected only on supported Node versions", () => {
  assert.equal(supportsSystemCa("22.14.0"), false);
  assert.equal(supportsSystemCa("22.15.0"), true);
  assert.equal(supportsSystemCa("23.7.0"), false);
  assert.equal(supportsSystemCa("23.8.0"), true);
  assert.equal(supportsSystemCa("24.0.0"), true);
  assert.deepEqual(getSystemCaArgs("22.14.0"), []);
  assert.deepEqual(getSystemCaArgs("22.15.0"), ["--use-system-ca"]);
  assert.deepEqual(getSystemCaArgs("24.16.0"), ["--use-system-ca"]);
});

test("foreground pairing command remains compatible with Node 22 and uses system CA on newer Node", () => {
  const repoRoot = path.resolve("test-sia-root");
  const pairingArgs = ["https://sia.example", "session-id", "pair-token", "owner-id"];
  const agentPath = path.join(repoRoot, "desktop-companion", "agent.js");
  assert.deepEqual(buildAgentArguments(pairingArgs, { repoRoot, nodeVersion: "22.14.0" }), [agentPath, ...pairingArgs]);
  assert.deepEqual(buildAgentArguments(pairingArgs, { repoRoot, nodeVersion: "22.15.0" }), ["--use-system-ca", agentPath, ...pairingArgs]);
  assert.deepEqual(buildAgentArguments(pairingArgs, { repoRoot, nodeVersion: "24.16.0" }), ["--use-system-ca", agentPath, ...pairingArgs]);
});

test("auto-start does not pass an unsupported Node option", () => {
  let call;
  launchDesktopCompanion({
    repoRoot: path.resolve("test-sia-root"),
    nodePath: "node-test",
    nodeVersion: "22.14.0",
    spawnProcess: (...args) => { call = args; return { unref() {} }; },
  });
  assert.deepEqual(call[1], [path.join(path.resolve("test-sia-root"), "desktop-companion", "agent.js")]);
});

test("pairing installs the Windows sign-in reconnect shortcut", async () => {
  let call;
  let exitHandler;
  const startupInstalled = installStartupAfterPairing({
    platform: "win32",
    scriptPath: "C:\\SIA\\scripts\\installDesktopCompanionStartup.ps1",
    spawnProcess: (...args) => {
      call = args;
      return { once(event, handler) { if (event === "exit") exitHandler = handler; } };
    },
  });

  assert.equal(call[0], "powershell.exe");
  assert.deepEqual(call[1], ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\SIA\\scripts\\installDesktopCompanionStartup.ps1"]);
  assert.equal(call[2].windowsHide, true);
  assert.equal(call[2].stdio, "ignore");
  exitHandler(0);
  assert.equal(await startupInstalled, true);
});

test("pairing does not create a Windows startup shortcut on other platforms", async () => {
  let spawned = false;
  assert.equal(await installStartupAfterPairing({ platform: "linux", spawnProcess: () => { spawned = true; } }), false);
  assert.equal(spawned, false);
});

test("a stuck Windows startup installer is stopped and reported", async () => {
  let killed = false;
  await assert.rejects(installStartupAfterPairing({
    platform: "win32",
    timeoutMs: 5,
    spawnProcess: () => ({ once() {}, kill() { killed = true; } }),
  }), /did not finish installing/i);
  assert.equal(killed, true);
});

test("second-PC instructions include setup prerequisites and separate browser access", () => {
  const guide = fs.readFileSync(path.join(__dirname, "../docs/SECOND_PC_SETUP.md"), "utf8");
  const installer = fs.readFileSync(path.join(__dirname, "../scripts/installSecondPc.ps1"), "utf8");
  const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8");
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
  assert.match(installer, /automatically adds itself to Windows Startup/i);
  assert.doesNotMatch(installer, /optionally run scripts\\installDesktopCompanionStartup\.ps1/i);
  assert.match(readme, /automatically adds a shortcut/i);
  assert.match(fs.readFileSync(path.join(__dirname, "../desktop-companion/agent.js"), "utf8"), /installStartupAfterPairing/);
  assert.match(installer, /https:\/\/sia-production-b745073e\.up\.railway\.app/);
  assert.match(client, /computer you want SIA to control/);
  const startupScript = fs.readFileSync(path.join(__dirname, "../scripts/installDesktopCompanionStartup.ps1"), "utf8");
  assert.match(startupScript, /startDesktopCompanion\.js/);
  assert.match(startupScript, /already set to reconnect/i);
  assert.match(startupScript, /ReleaseComObject/);
  assert.doesNotMatch(startupScript, /--use-system-ca/);
});
