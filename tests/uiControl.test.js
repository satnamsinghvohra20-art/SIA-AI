const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const system = require("../server/deviceControl/handlers/system");
const uiPath = require.resolve("../server/deviceControl/handlers/uiControl");

const original = {
  execFile: childProcess.execFile,
  takeScreenshot: system.takeScreenshot,
};

function restore() {
  childProcess.execFile = original.execFile;
  system.takeScreenshot = original.takeScreenshot;
  delete require.cache[uiPath];
}

test("UI controls validate inputs and dispatch desktop actions through mocked processes", async (t) => {
  const executed = [];
  t.after(restore);
  childProcess.execFile = (command, args, options, callback) => {
    executed.push({ command, args, options });
    callback(null, "", "");
  };
  const ui = require(uiPath);
  await assert.rejects(ui.click({ x: "1", y: 2 }), /finite screen coordinates/);
  await assert.rejects(ui.typeText({ text: "" }), /text is required/);
  await assert.rejects(ui.pressKey({ key: "" }), /key is required/);

  assert.deepEqual(await ui.click({ x: 15, y: 25, double: true }, {
    platform: "win32",
    runImpl: async (command, args) => { executed.push({ command, args }); return ""; },
  }), { clicked: { x: 15, y: 25, button: "left", double: true } });
  let typedCommand;
  assert.deepEqual(await ui.typeText({ text: "safe test text" }, {
    platform: "win32",
    runImpl: async (command, args, options) => { typedCommand = { command, args, options }; return ""; },
  }), { typed: "safe test text" });
  assert.equal(typedCommand.command, "powershell.exe");
  assert.equal(typedCommand.options.timeout, 15_000);
  assert.match(typedCommand.args.at(-1), /FromBase64String/);
  let pressedCommand;
  assert.deepEqual(await ui.pressKey({ key: "ctrl+shift+n" }, {
    platform: "win32",
    runImpl: async (command, args, options) => { pressedCommand = { command, args, options }; return ""; },
  }), { pressed: "ctrl+shift+n" });
  assert.match(pressedCommand.args.at(-1), /SendWait\('\^\+n'\)/);
  assert.deepEqual(await ui.scroll({ direction: "up", amount: 2 }, {
    platform: "win32",
    runImpl: async (command, args) => { executed.push({ command, args }); return ""; },
  }), { scrolled: { direction: "up", amount: 2 } });
  assert.equal(executed.length, 2);
  assert.equal(executed[0].command, "powershell.exe");
  assert.equal(executed[0].args[0], "-NoProfile");
});

test("Windows typing and key presses wait for PowerShell and surface failures", async () => {
  const ui = require(uiPath);
  for (const action of [
    () => ui.typeText({ text: "hello" }, { platform: "win32", runImpl: async () => { throw new Error("paste failed"); } }),
    () => ui.pressKey({ key: "enter" }, { platform: "win32", runImpl: async () => { throw new Error("key failed"); } }),
  ]) {
    await assert.rejects(action(), /failed/);
  }

  let release;
  let completed = false;
  const pending = ui.typeText({ text: "wait for paste" }, {
    platform: "win32",
    runImpl: () => new Promise((resolve) => { release = resolve; }),
  }).then((result) => { completed = true; return result; });
  await Promise.resolve();
  assert.equal(completed, false, "typing must not report success while PowerShell is still running");
  release("");
  assert.deepEqual(await pending, { typed: "wait for paste" });
  assert.equal(completed, true);
});

test("typing uses awaited OS commands and safely encodes macOS clipboard text", async () => {
  const ui = require(uiPath);
  const text = "Satnam's note\nwith emoji 😊";
  let macCall;
  assert.deepEqual(await ui.typeText({ text }, {
    platform: "darwin",
    runImpl: async (command, args, options) => { macCall = { command, args, options }; return ""; },
  }), { typed: text });
  assert.equal(macCall.command, "osascript");
  assert.equal(macCall.options.timeout, 15_000);
  assert.match(macCall.args.at(-1), /base64 -D/);
  assert.ok(!macCall.args.at(-1).includes(text), "untrusted text must not be inserted into AppleScript source");

  let linuxCall;
  await ui.typeText({ text: "paste this" }, {
    platform: "linux",
    runImpl: async (command, args, options) => { linuxCall = { command, args, options }; return ""; },
  });
  assert.equal(linuxCall.command, "xdotool");
  assert.deepEqual(linuxCall.args, ["type", "--clearmodifiers", "--", "paste this"]);
  assert.equal(linuxCall.options.timeout, 15_000);
});

test("key presses accept named keys and safe modifier combos, and reject injected text", async () => {
  const ui = require(uiPath);
  assert.deepEqual(ui.parseKeyCombo("CTRL+Shift+N"), { modifiers: ["ctrl", "shift"], base: "n" });
  assert.deepEqual(ui.parseKeyCombo("cmd+c"), { modifiers: ["cmd"], base: "c" });
  for (const key of ["enter; Start-Process calc", "ctrl+", "ctrl+ctrl+c", "'"]) {
    assert.throws(() => ui.parseKeyCombo(key), /supported/);
  }
});

test("Windows UI click reports PowerShell failures instead of claiming a click", async () => {
  const ui = require(uiPath);
  await assert.rejects(
    ui.click({ x: 15, y: 25 }, {
      platform: "win32",
      runImpl: async () => { throw new Error("PowerShell click failed"); },
    }),
    /PowerShell click failed/,
  );
});

test("UI clicks honor mouse buttons, double-click settings, and reject unsupported combinations", async () => {
  const ui = require(uiPath);
  let script;
  await ui.click({ x: 15, y: 25, button: "right" }, {
    platform: "win32",
    runImpl: async (_command, args) => { script = args.at(-1); return ""; },
  });
  assert.match(script, /mouse_event\(0x0008/);
  assert.match(script, /mouse_event\(0x0010/);
  await ui.click({ x: 15, y: 25, button: "middle", double: true }, {
    platform: "win32",
    runImpl: async (_command, args) => { script = args.at(-1); return ""; },
  });
  assert.match(script, /mouse_event\(0x0020/);
  assert.match(script, /mouse_event\(0x0040/);
  assert.match(script, /-lt 2/);
  await assert.rejects(ui.click({ x: 1, y: 2, button: "middle" }, {
    platform: "darwin", runImpl: async () => "",
  }), /Middle-click is not supported/);
  await assert.rejects(ui.click({ x: 1e20, y: 2 }, { platform: "win32" }), /finite screen coordinates/);
});

test("scroll validates direction and bounded steps, and never hides platform failures", async () => {
  const ui = require(uiPath);
  await assert.rejects(ui.scroll({ direction: "sideways", amount: 2 }, { platform: "win32" }), /direction must be up or down/);
  await assert.rejects(ui.scroll({ direction: "down", amount: 21 }, { platform: "win32" }), /whole number from 1 to 20/);
  await assert.rejects(ui.scroll({ direction: "up", amount: "1; calc" }, { platform: "win32" }), /whole number from 1 to 20/);
  await assert.rejects(ui.scroll({ direction: "down", amount: 2 }, {
    platform: "darwin", runImpl: async () => { throw new Error("AppleScript scroll failed"); },
  }), /AppleScript scroll failed/);
  const linuxCalls = [];
  assert.deepEqual(await ui.scroll({ direction: "up", amount: 2 }, {
    platform: "linux", runImpl: async (_command, args) => { linuxCalls.push(args); return ""; },
  }), { scrolled: { direction: "up", amount: 2 } });
  assert.deepEqual(linuxCalls, [["click", "4"], ["click", "4"]]);
});

test("UI screenshot control delegates capture and returns its result", async (t) => {
  t.after(restore);
  system.takeScreenshot = async () => ({ screenshot: "mock://screenshot.png" });
  const ui = require(uiPath);
  assert.deepEqual(await ui.readScreen({}, { visibleElementsImpl: async () => [{ name: "Add to Cart", role: "Button", x: 420, y: 740 }] }), {
    screenshot: "mock://screenshot.png",
    visibleElements: [{ name: "Add to Cart", role: "Button", x: 420, y: 740 }],
    note: "Captured the screen and read visible controls/text from the foreground window. Use the listed on-screen names and coordinates to choose actions.",
  });
});

test("accessibility snapshot parses one Windows UI Automation element", async () => {
  const ui = require(uiPath);
  const elements = await ui.readAccessibleElements({
    platform: "win32",
    runImpl: async (_command, _args, options) => {
      assert.equal(options.timeout, 30_000);
      return JSON.stringify({ name: "Add to Cart", role: "ControlType.Button", x: 420.4, y: 740.2 });
    },
  });
  assert.deepEqual(elements, [{ name: "Add to Cart", role: "Button", x: 420, y: 740 }]);
});

test("accessibility snapshots preserve enabled state for purchase controls", () => {
  const ui = require(uiPath);
  assert.deepEqual(ui.parseVisibleElements(JSON.stringify([
    { name: "Add to Cart", role: "ControlType.Button", enabled: false, x: 10, y: 20 },
    { name: "Buy Now", role: "ControlType.Button", enabled: true, x: 30, y: 40 },
  ])), [
    { name: "Add to Cart", role: "Button", enabled: false, x: 10, y: 20 },
    { name: "Buy Now", role: "Button", enabled: true, x: 30, y: 40 },
  ]);
});

test("accessibility snapshot fails clearly on malformed output", async () => {
  const ui = require(uiPath);
  await assert.rejects(ui.readAccessibleElements({ platform: "win32", runImpl: async () => "not-json" }), /unreadable screen data/);
});
