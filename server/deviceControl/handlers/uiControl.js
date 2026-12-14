const { execFile } = require("child_process");
const os = require("os");
const system = require("./system");

const PLATFORM = os.platform();

function run(cmd, args = [], { timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.toString() || err.message));
      resolve(stdout?.toString().trim() || "");
    });
  });
}

async function click({ x, y, button = "left", double = false }, { runImpl = run, platform = PLATFORM } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 10_000 || Math.abs(y) > 10_000) {
    throw new Error("x and y must be finite screen coordinates between -10000 and 10000");
  }
  const clickButton = String(button || "left").toLowerCase();
  if (!["left", "right", "middle"].includes(clickButton)) throw new Error("button must be left, right, or middle");
  if (typeof double !== "boolean") throw new Error("double must be true or false");

  if (platform === "win32") {
    const clicks = double ? 2 : 1;
    const flags = { left: ["0x0002", "0x0004"], right: ["0x0008", "0x0010"], middle: ["0x0020", "0x0040"] }[clickButton];
    const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${Math.trunc(x)},${Math.trunc(y)}); Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Click { [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, int extra); }'; for ($i=0; $i -lt ${clicks}; $i++) { [Click]::mouse_event(${flags[0]},0,0,0,0); [Click]::mouse_event(${flags[1]},0,0,0,0); }`;
    // Wait for Windows to finish the click script. Detached UI clicks could
    // report success before the click ran, or hide a PowerShell failure.
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  } else if (platform === "darwin") {
    if (clickButton === "middle") throw new Error("Middle-click is not supported on macOS by this control.");
    const clickCount = double ? 2 : 1;
    const modifier = clickButton === "right" ? " using {control down}" : "";
    const script = `tell application "System Events" to ${clickCount === 2 ? "double " : ""}click at {${Math.trunc(x)}, ${Math.trunc(y)}}${modifier}`;
    await runImpl("osascript", ["-e", script]);
  } else if (platform === "linux") {
    await runImpl("xdotool", ["mousemove", String(Math.trunc(x)), String(Math.trunc(y))]);
    const buttonNumber = { left: "1", middle: "2", right: "3" }[clickButton];
    for (let i = 0; i < (double ? 2 : 1); i++) await runImpl("xdotool", ["click", "--clearmodifiers", buttonNumber]);
  } else {
    throw new Error(`Click control is not supported on ${platform}.`);
  }
  return { clicked: { x: Math.trunc(x), y: Math.trunc(y), button: clickButton, double } };
}

async function typeText({ text }, { runImpl = run, platform = PLATFORM } = {}) {
  if (typeof text !== "string" || !text.length) throw new Error("text is required");

  if (platform === "win32") {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    const script = `Add-Type -AssemblyName System.Windows.Forms; $bytes = [Convert]::FromBase64String('${b64}'); $decoded = [System.Text.Encoding]::UTF8.GetString($bytes); Set-Clipboard -Value $decoded; Start-Sleep -Milliseconds 60; [System.Windows.Forms.SendKeys]::SendWait('^v');`;
    await runImpl("powershell.exe", ["-Sta", "-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000 });
  } else if (platform === "darwin") {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    const script = `do shell script "printf '%s' '${b64}' | /usr/bin/base64 -D | /usr/bin/pbcopy"\ntell application "System Events" to keystroke "v" using {command down}`;
    await runImpl("osascript", ["-e", script], { timeout: 15_000 });
  } else {
    await runImpl("xdotool", ["type", "--clearmodifiers", "--", text], { timeout: 15_000 });
  }
  return { typed: text };
}

const KEY_ALIASES = Object.freeze({ esc: "escape", return: "enter", control: "ctrl", command: "cmd", option: "alt" });
const NAMED_KEYS = new Set(["enter", "tab", "escape", "backspace", "delete", "insert", "home", "end", "pageup", "pagedown", "up", "down", "left", "right", "space"]);

function parseKeyCombo(key) {
  if (typeof key !== "string" || !key.trim()) throw new Error("key is required");
  const parts = key.toLowerCase().split("+").map((part) => part.trim()).map((part) => KEY_ALIASES[part] || part);
  if (parts.some((part) => !part)) throw new Error("key must be a supported key name or modifier combo");
  const modifiers = parts.slice(0, -1);
  const base = parts.at(-1);
  const supportedModifiers = new Set(["ctrl", "cmd", "alt", "shift"]);
  if (modifiers.some((modifier) => !supportedModifiers.has(modifier)) || new Set(modifiers).size !== modifiers.length) {
    throw new Error("key must use supported modifiers: ctrl, cmd, alt, or shift");
  }
  if (!(NAMED_KEYS.has(base) || /^f(?:[1-9]|1[0-2])$/.test(base) || /^[a-z0-9]$/.test(base))) {
    throw new Error("key must be a supported key name, F1-F12, or a single letter or number");
  }
  return { modifiers, base };
}

function windowsSendKeys({ modifiers, base }) {
  const prefix = modifiers.map((modifier) => ({ ctrl: "^", cmd: "^", alt: "%", shift: "+" })[modifier]).join("");
  const named = {
    enter: "{ENTER}", tab: "{TAB}", escape: "{ESC}", backspace: "{BACKSPACE}", delete: "{DELETE}",
    insert: "{INSERT}", home: "{HOME}", end: "{END}", pageup: "{PGUP}", pagedown: "{PGDN}",
    up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}", space: " ",
  };
  return prefix + (named[base] || (base.startsWith("f") ? `{${base.toUpperCase()}}` : base));
}

// Accept only single keys and explicit modifier combos; callers should use ui_type for text.
async function pressKey({ key }, { runImpl = run, platform = PLATFORM } = {}) {
  if (typeof key !== "string" || !key.length) throw new Error("key is required");
  const parsed = parseKeyCombo(key);

  if (platform === "win32") {
    const sequence = windowsSendKeys(parsed);
    const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${sequence.replace(/'/g, "''")}')`;
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000 });
  } else if (platform === "darwin") {
    const keyCodes = { enter: 36, tab: 48, escape: 53, backspace: 51, delete: 117, insert: 114, home: 115, end: 119, pageup: 116, pagedown: 121, up: 126, down: 125, left: 123, right: 124, space: 49 };
    const modifiers = parsed.modifiers.map((modifier) => ({ cmd: "command down", ctrl: "control down", alt: "option down", shift: "shift down" })[modifier]);
    const using = modifiers.length ? ` using {${modifiers.join(", ")}}` : "";
    const script = Object.hasOwn(keyCodes, parsed.base)
      ? `tell application "System Events" to key code ${keyCodes[parsed.base]}${using}`
      : `tell application "System Events" to keystroke "${parsed.base}"${using}`;
    await runImpl("osascript", ["-e", script]);
  } else {
    const keyNames = { enter: "Return", tab: "Tab", escape: "Escape", backspace: "BackSpace", delete: "Delete", insert: "Insert", home: "Home", end: "End", pageup: "Prior", pagedown: "Next", up: "Up", down: "Down", left: "Left", right: "Right", space: "space" };
    const modifierNames = { ctrl: "ctrl", cmd: "Super", alt: "alt", shift: "shift" };
    const sequence = [...parsed.modifiers.map((modifier) => modifierNames[modifier]), keyNames[parsed.base] || parsed.base.toUpperCase()].join("+");
    await runImpl("xdotool", ["key", "--clearmodifiers", sequence]);
  }
  return { pressed: key };
}

async function scroll({ direction = "down", amount = 3 }, { runImpl = run, platform = PLATFORM } = {}) {
  const dir = String(direction).toLowerCase();
  if (dir !== "up" && dir !== "down") throw new Error("direction must be up or down");
  const steps = Number(amount);
  if (!Number.isInteger(steps) || steps < 1 || steps > 20) throw new Error("amount must be a whole number from 1 to 20");
  if (platform === "win32") {
    const delta = dir === "up" ? 120 * steps : -120 * steps;
    const script = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Scroll{[DllImport("user32.dll")]public static extern void mouse_event(uint f,uint dx,uint dy,uint data,int extra);}'; [Scroll]::mouse_event(0x0800,0,0,${delta},0)`;
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  } else if (platform === "darwin") {
    const clicks = dir === "up" ? steps : -steps;
    await runImpl("osascript", ["-e", `tell application "System Events" to scroll ${clicks}`]);
  } else if (platform === "linux") {
    const button = dir === "up" ? "4" : "5";
    for (let i = 0; i < steps; i++) await runImpl("xdotool", ["click", button]);
  } else {
    throw new Error(`Scroll control is not supported on ${platform}.`);
  }
  return { scrolled: { direction: dir, amount: steps } };
}

function parseVisibleElements(output) {
  let parsed;
  try { parsed = output ? JSON.parse(output) : []; }
  catch { throw new Error("Windows accessibility returned unreadable screen data."); }
  const rows = parsed == null ? [] : Array.isArray(parsed) ? parsed : [parsed];
  return rows.filter((item) => item && typeof item.name === "string" && Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y)))
    .slice(0, 160)
    .map((item) => ({
      name: item.name.replace(/\s+/g, " ").trim().slice(0, 180),
      role: String(item.role || "Element").replace(/^ControlType\./, ""),
      ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
      x: Math.round(Number(item.x)),
      y: Math.round(Number(item.y)),
    }))
    .filter((item) => item.name);
}

async function readAccessibleElements({ runImpl = run, platform = PLATFORM } = {}) {
  if (platform !== "win32") return [];
  const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$null = Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SiaForegroundWindow { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }'
$handle = [SiaForegroundWindow]::GetForegroundWindow()
if ($handle -eq [IntPtr]::Zero) { '[]'; exit }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$rows = New-Object 'System.Collections.Generic.List[object]'
for ($i = 0; $i -lt $all.Count -and $rows.Count -lt 160; $i++) {
  try {
    $item = $all.Item($i)
    $current = $item.Current
    $bounds = $current.BoundingRectangle
    if (-not $current.IsOffscreen -and $current.Name -and $bounds.Width -gt 0 -and $bounds.Height -gt 0) {
      $name = ([string]$current.Name -replace '\\s+', ' ').Trim()
      if ($name.Length -gt 180) { $name = $name.Substring(0, 180) }
      $rows.Add([pscustomobject]@{
        name = $name
        role = $current.ControlType.ProgrammaticName
        enabled = [bool]$current.IsEnabled
        x = [int][Math]::Round($bounds.Left + ($bounds.Width / 2))
        y = [int][Math]::Round($bounds.Top + ($bounds.Height / 2))
      })
    }
  } catch { }
}
ConvertTo-Json -InputObject @($rows.ToArray()) -Compress -Depth 3
`;
  const output = await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000 });
  return parseVisibleElements(output);
}

// Return the screenshot path plus a local accessibility snapshot of the
// foreground window. The text/coordinate snapshot lets a hosted model ground
// clicks without trying to open a local screenshot path it cannot access.
async function readScreen(_params = {}, { screenshotImpl = system.takeScreenshot, visibleElementsImpl = readAccessibleElements } = {}) {
  const shot = await screenshotImpl();
  let visibleElements = [];
  let accessibilityError = null;
  try { visibleElements = await visibleElementsImpl(); }
  catch (error) { accessibilityError = error.message || "Could not inspect accessible screen labels."; }
  const note = visibleElements.length
    ? "Captured the screen and read visible controls/text from the foreground window. Use the listed on-screen names and coordinates to choose actions."
    : accessibilityError
      ? "Captured a screenshot, but accessible screen text could not be read. Do not guess a click target; ask for a clearer screen or user guidance."
      : "Captured a screenshot; no visible accessible controls or text were found in the foreground window.";
  return { screenshot: shot.screenshot, visibleElements, ...(accessibilityError ? { accessibilityError } : {}), note };
}

module.exports = { click, typeText, pressKey, scroll, readScreen, readAccessibleElements, parseVisibleElements, parseKeyCombo };
