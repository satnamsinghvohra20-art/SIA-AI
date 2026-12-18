const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const test = require("node:test");
const { buildWindowsMediaScript } = require("../server/deviceControl/handlers/windowsMedia");

test("Windows media scripts request the matching native transport action", () => {
  assert.match(buildWindowsMediaScript("play_pause"), /TryTogglePlayPauseAsync\(\)/);
  assert.match(buildWindowsMediaScript("next"), /TrySkipNextAsync\(\)/);
  assert.match(buildWindowsMediaScript("previous"), /TrySkipPreviousAsync\(\)/);
  assert.match(buildWindowsMediaScript("stop"), /TryStopAsync\(\)/);
  assert.throws(() => buildWindowsMediaScript("launch"), /Unsupported Windows media action/);
});

test("Windows media scripts verify playback state or track change before success", () => {
  const script = buildWindowsMediaScript("next");
  assert.match(script, /TryGetMediaPropertiesAsync\(\)/);
  assert.match(script, /\$afterTrack -ne \$beforeTrack/);
  assert.match(script, /MEDIA_ACTION_VERIFIED/);
  assert.match(script, /MEDIA_ACTION_UNVERIFIED/);
  assert.match(script, /accepted = \$accepted/);
  assert.match(script, /code = if \(\$accepted\) \{ 'MEDIA_ACTION_UNVERIFIED' \}/);
  assert.match(script, /ok = \$accepted -and \$verified/);
});

test("Windows media PowerShell parses without issuing any playback command", { skip: process.platform !== "win32" }, async () => {
  const scriptBase64 = Buffer.from(buildWindowsMediaScript("next"), "utf8").toString("base64");
  const command = [
    `$scriptText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${scriptBase64}'))`,
    "$tokens = $null; $parseErrors = $null",
    "[System.Management.Automation.Language.Parser]::ParseInput($scriptText, [ref]$tokens, [ref]$parseErrors) | Out-Null",
    "if ($parseErrors.Count) { $parseErrors | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }",
    "[Console]::Out.Write('PARSE_OK')",
  ].join("; ");
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", command,
  ], { timeout: 90_000, windowsHide: true });
  assert.equal(stdout, "PARSE_OK");
});
