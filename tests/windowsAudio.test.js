const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const test = require("node:test");
const { buildWindowsAudioScript } = require("../server/deviceControl/handlers/windowsAudio");
const { createPowerShellRunner } = require("../server/deviceControl/powershellRunner");

test("Windows audio commands use explicit mute state and exact bounded volume", () => {
  const unmuteScript = buildWindowsAudioScript({ mute: false });
  const muteScript = buildWindowsAudioScript({ mute: true });
  const volumeScript = buildWindowsAudioScript({ level: 72 });
  const adjustScript = buildWindowsAudioScript({ delta: 12 });

  assert.match(unmuteScript, /SetMute\(\$false\)/);
  assert.match(muteScript, /SetMute\(\$true\)/);
  assert.match(muteScript, /GetMute\(\)/);
  assert.match(volumeScript, /SetVolume\(0\.72\)/);
  assert.match(volumeScript, /GetVolume\(\)/);
  assert.match(adjustScript, /AdjustVolume\(0\.12\)/);
  assert.match(adjustScript, /CultureInfo\]::InvariantCulture/);
  assert.doesNotMatch(muteScript, /\[Console\]::Out\.Write/);
  assert.doesNotMatch(muteScript, /SendKeys/);
  assert.doesNotMatch(muteScript, /catch\s*\{\s*\}/);
  assert.throws(() => buildWindowsAudioScript({}), /exactly one mute state/);
  assert.throws(() => buildWindowsAudioScript({ mute: true, level: 20 }), /exactly one mute state/);
  assert.throws(() => buildWindowsAudioScript({ delta: 101 }), /between -100 and 100/);
});

test("Windows Core Audio interop script compiles without changing audio state", { skip: process.platform !== "win32" }, async () => {
  const script = buildWindowsAudioScript({ mute: false })
    .replace(/^\[SiaWindowsAudio\]::SetMute\(\$false\);.*$/m, "'compiled'");
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", script,
  ], { timeout: 120_000, windowsHide: true });
  assert.equal(stdout.trim(), "compiled");
});

test("persistent Windows PowerShell can run mute repeatedly without Add-Type conflicts", { skip: process.platform !== "win32" }, async () => {
  const runner = createPowerShellRunner({ platform: "win32" });
  const system = require("../server/deviceControl/handlers/system");
  try {
    const probe = buildWindowsAudioScript({ mute: false })
      .replace(/^\[SiaWindowsAudio\]::SetMute\(\$false\);.*$/m, "[SiaWindowsAudio]::GetMute().ToString().ToLowerInvariant()");
    const wasMuted = (await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe], { timeout: 120_000 })) === "true";
    assert.deepEqual(await system.setVolume({ mute: wasMuted }, { runImpl: runner.run, platform: "win32" }), { muted: wasMuted, verified: true });
    assert.deepEqual(await system.setVolume({ mute: wasMuted }, { runImpl: runner.run, platform: "win32" }), { muted: wasMuted, verified: true });
  } finally {
    runner.close();
  }
});
