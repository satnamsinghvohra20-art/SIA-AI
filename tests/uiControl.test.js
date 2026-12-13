const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const system = require("../server/deviceControl/handlers/system");
const uiPath = require.resolve("../server/deviceControl/handlers/uiControl");

const original = {
  spawn: childProcess.spawn,
  execFile: childProcess.execFile,
  takeScreenshot: system.takeScreenshot,
};

function restore() {
  childProcess.spawn = original.spawn;
  childProcess.execFile = original.execFile;
  system.takeScreenshot = original.takeScreenshot;
  delete require.cache[uiPath];
}

test("UI controls validate inputs and dispatch desktop actions through mocked processes", async (t) => {
  const spawned = [];
  const executed = [];
  t.after(restore);
  childProcess.spawn = (command, args, options) => {
    spawned.push({ command, args, options });
    return { unref() {} };
  };
  childProcess.execFile = (command, args, options, callback) => {
    executed.push({ command, args, options });
    callback(null, "", "");
  };
  const ui = require(uiPath);
  await assert.rejects(ui.click({ x: "1", y: 2 }), /x and y \(numbers\) are required/);
  await assert.rejects(ui.typeText({ text: "" }), /text is required/);
  await assert.rejects(ui.pressKey({ key: "" }), /key is required/);

  assert.deepEqual(await ui.click({ x: 15, y: 25, double: true }, {
    platform: "win32",
    runImpl: async (command, args) => { executed.push({ command, args }); return ""; },
  }), { clicked: { x: 15, y: 25, button: "left", double: true } });
  assert.deepEqual(await ui.typeText({ text: "safe test text" }), { typed: "safe test text" });
  assert.deepEqual(await ui.pressKey({ key: "enter" }), { pressed: "enter" });
  assert.deepEqual(await ui.scroll({ direction: "up", amount: 2 }), { scrolled: { direction: "up", amount: 2 } });
  assert.equal(spawned.length, 2);
  assert.ok(spawned.every((item) => item.command === "powershell.exe"));
  assert.equal(executed.length, 2);
  assert.equal(executed[0].command, "powershell.exe");
  assert.equal(executed[0].args[0], "-NoProfile");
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

test("accessibility snapshot fails clearly on malformed output", async () => {
  const ui = require(uiPath);
  await assert.rejects(ui.readAccessibleElements({ platform: "win32", runImpl: async () => "not-json" }), /unreadable screen data/);
});
