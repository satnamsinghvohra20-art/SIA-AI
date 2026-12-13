const { execFile, spawn } = require("child_process");
const os = require("os");
const system = require("./system");

const PLATFORM = os.platform();

function launchDetached(cmd, args = []) {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      setTimeout(resolve, 60);
    } catch (_) {
      resolve();
    }
  });
}

function run(cmd, args = [], { timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.toString() || err.message));
      resolve(stdout?.toString().trim() || "");
    });
  });
}

async function click({ x, y, button = "left", double = false }, { runImpl = run, platform = PLATFORM } = {}) {
  if (typeof x !== "number" || typeof y !== "number") {
    throw new Error("x and y (numbers) are required");
  }

  if (platform === "win32") {
    const clicks = double ? 2 : 1;
    const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x},${y}); Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Click { [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, int extra); }'; for ($i=0; $i -lt ${clicks}; $i++) { [Click]::mouse_event(0x0002,0,0,0,0); [Click]::mouse_event(0x0004,0,0,0,0); }`;
    // Wait for Windows to finish the click script. Detached UI clicks could
    // report success before the click ran, or hide a PowerShell failure.
    await runImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  } else if (platform === "darwin") {
    const clickCount = double ? 2 : 1;
    const script = `tell application "System Events" to ${clickCount === 2 ? "double " : ""}click at {${x}, ${y}}`;
    await runImpl("osascript", ["-e", script]);
  } else {
    const args = ["mousemove", String(x), String(y)];
    await runImpl("xdotool", args);
    await runImpl("xdotool", ["click", "--clearmodifiers", double ? "--repeat" : "", "1"].filter(Boolean));
    if (double) await runImpl("xdotool", ["click", "1"]);
  }
  return { clicked: { x, y, button, double } };
}

async function typeText({ text }) {
  if (typeof text !== "string" || !text.length) throw new Error("text is required");

  if (PLATFORM === "win32") {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    const script = `Add-Type -AssemblyName System.Windows.Forms; $bytes = [Convert]::FromBase64String('${b64}'); $decoded = [System.Text.Encoding]::UTF8.GetString($bytes); Set-Clipboard -Value $decoded; Start-Sleep -Milliseconds 60; [System.Windows.Forms.SendKeys]::SendWait('^v');`;
    await launchDetached("powershell.exe", ["-Sta", "-NoProfile", "-NonInteractive", "-Command", script]);
  } else if (PLATFORM === "darwin") {
    const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const script = `set the clipboard to "${escaped}"\ntell application "System Events" to keystroke "v" using {command down}`;
    await run("osascript", ["-e", script]).catch(async () => {
      await run("osascript", ["-e", `tell application "System Events" to keystroke "${escaped}"`]);
    });
  } else {
    await run("xdotool", ["type", "--clearmodifiers", "--", text]);
  }
  return { typed: text };
}

// Named keys -> platform key syntax, e.g. "enter", "tab", "escape", "cmd+c"
async function pressKey({ key }) {
  if (typeof key !== "string" || !key.length) throw new Error("key is required");

  if (PLATFORM === "win32") {
    const map = { enter: "{ENTER}", tab: "{TAB}", escape: "{ESC}", backspace: "{BACKSPACE}", up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}" };
    const seq = map[key.toLowerCase()] || `{${key}}`;
    await launchDetached("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("${seq}")`]);
  } else if (PLATFORM === "darwin") {
    const map = { enter: "return", escape: "escape", backspace: "delete", tab: "tab", up: "up arrow", down: "down arrow", left: "left arrow", right: "right arrow" };
    const named = map[key.toLowerCase()];
    if (named) {
      await run("osascript", ["-e", `tell application "System Events" to key code (key code of "${named}")`]).catch(async () => {
        await run("osascript", ["-e", `tell application "System Events" to keystroke ${named === "return" ? "return" : `"${key}"`}`]);
      });
    } else {
      // combo like "cmd+c"
      const parts = key.split("+");
      const baseKey = parts[parts.length - 1];
      const modifiers = parts.slice(0, -1).map((m) => {
        if (m === "cmd" || m === "command") return "command down";
        if (m === "ctrl" || m === "control") return "control down";
        if (m === "alt" || m === "option") return "option down";
        if (m === "shift") return "shift down";
        return "";
      }).filter(Boolean);
      const modStr = modifiers.length ? ` using {${modifiers.join(", ")}}` : "";
      await run("osascript", ["-e", `tell application "System Events" to keystroke "${baseKey}"${modStr}`]);
    }
  } else {
    await run("xdotool", ["key", "--clearmodifiers", key]);
  }
  return { pressed: key };
}

async function scroll({ direction = "down", amount = 3 }) {
  const dir = String(direction).toLowerCase();
  if (PLATFORM === "win32") {
    const delta = dir === "up" ? 120 * amount : -120 * amount;
    const script = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Scroll{[DllImport("user32.dll")]public static extern void mouse_event(uint f,uint dx,uint dy,uint data,int extra);}'; [Scroll]::mouse_event(0x0800,0,0,${delta},0)`;
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  } else if (PLATFORM === "darwin") {
    const clicks = dir === "up" ? amount : -amount;
    await run("osascript", ["-e", `tell application "System Events" to scroll ${clicks}`]).catch(() => {});
  } else {
    const button = dir === "up" ? "4" : "5";
    for (let i = 0; i < amount; i++) await run("xdotool", ["click", button]);
  }
  return { scrolled: { direction: dir, amount } };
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

module.exports = { click, typeText, pressKey, scroll, readScreen, readAccessibleElements, parseVisibleElements };
