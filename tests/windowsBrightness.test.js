const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const test = require("node:test");
const system = require("../server/deviceControl/handlers/system");

async function generatedBrightnessScript() {
  let script = "";
  await system.setBrightness({ percent: 95 }, {
    platform: "win32",
    runImpl: async (_command, args) => {
      script = args.at(-1);
      return JSON.stringify({ success: true, code: "BRIGHTNESS_VERIFIED", brightness: 95 });
    },
  });
  return script;
}

test("Windows brightness checks WMI status and reads the active monitor back", async () => {
  const script = await generatedBrightnessScript();
  assert.match(script, /WmiSetBrightness/);
  assert.match(script, /ReturnValue/);
  assert.match(script, /CurrentBrightness/);
  assert.match(script, /BRIGHTNESS_VERIFIED/);
  assert.match(script, /BRIGHTNESS_UNVERIFIED/);
});

test("Windows brightness PowerShell parses without changing the display", { skip: process.platform !== "win32" }, async () => {
  const scriptBase64 = Buffer.from(await generatedBrightnessScript(), "utf8").toString("base64");
  const command = [
    `$scriptText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${scriptBase64}'))`,
    "$tokens = $null; $parseErrors = $null",
    "[System.Management.Automation.Language.Parser]::ParseInput($scriptText, [ref]$tokens, [ref]$parseErrors) | Out-Null",
    "if ($parseErrors.Count) { $parseErrors | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }",
    "[Console]::Out.Write('PARSE_OK')",
  ].join("; ");
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", command,
  ], { timeout: 30_000, windowsHide: true });
  assert.equal(stdout, "PARSE_OK");
});
