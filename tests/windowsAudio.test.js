const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const test = require("node:test");
const { buildWindowsAudioScript } = require("../server/deviceControl/handlers/windowsAudio");

test("Windows audio commands use explicit mute state and exact bounded volume", () => {
  const unmuteScript = buildWindowsAudioScript({ mute: false });
  const muteScript = buildWindowsAudioScript({ mute: true });
  const volumeScript = buildWindowsAudioScript({ level: 72 });

  assert.match(unmuteScript, /SetMute\(\$false\)/);
  assert.match(muteScript, /SetMute\(\$true\)/);
  assert.match(volumeScript, /SetVolume\(0\.72\)/);
  assert.doesNotMatch(muteScript, /SendKeys/);
  assert.doesNotMatch(muteScript, /catch\s*\{\s*\}/);
  assert.throws(() => buildWindowsAudioScript({}), /mute state or numeric volume/);
});

test("Windows Core Audio interop script compiles without changing audio state", { skip: process.platform !== "win32" }, async () => {
  const script = buildWindowsAudioScript({ mute: false })
    .replace(/^\[SiaWindowsAudio\]::SetMute\(\$false\)\s*$/m, "[Console]::Out.Write('compiled')");
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", script,
  ], { timeout: 120_000, windowsHide: true });
  assert.equal(stdout, "compiled");
});
