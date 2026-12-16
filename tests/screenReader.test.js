const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const childProcess = require("node:child_process");
const system = require("../server/deviceControl/handlers/system");
const openrouter = require("../server/openrouterClient");
const registry = require("../server/modelRegistry");
const screenReaderPath = require.resolve("../server/deviceControl/handlers/screenReader");

const original = {
  execFile: childProcess.execFile,
  focusExistingWindow: system.focusExistingWindow,
  takeScreenshot: system.takeScreenshot,
  callOpenRouter: openrouter.callOpenRouter,
  isFreeTierAccount: openrouter.isFreeTierAccount,
  getModelForCategory: registry.getModelForCategory,
};

function restore() {
  childProcess.execFile = original.execFile;
  system.focusExistingWindow = original.focusExistingWindow;
  system.takeScreenshot = original.takeScreenshot;
  openrouter.callOpenRouter = original.callOpenRouter;
  openrouter.isFreeTierAccount = original.isFreeTierAccount;
  registry.getModelForCategory = original.getModelForCategory;
  delete require.cache[screenReaderPath];
}

test("screen reader captures a target app and sends the image to the vision model", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-screen-reader-test-"));
  const screenshotPath = path.join(tempDir, "screen.png");
  await fs.writeFile(screenshotPath, Buffer.from([137, 80, 78, 71]));
  const focused = [];
  const calls = [];
  t.after(async () => { restore(); await fs.rm(tempDir, { recursive: true, force: true }); });

  system.focusExistingWindow = async (name) => { focused.push(name); };
  system.takeScreenshot = async () => ({ screenshot: screenshotPath });
  childProcess.execFile = (...args) => {
    args.at(-1)(null, JSON.stringify([{ ProcessName: "msedge", MainWindowTitle: "WhatsApp Web" }]), "");
  };
  openrouter.isFreeTierAccount = () => true;
  registry.getModelForCategory = (category, options) => {
    assert.equal(category, "vision");
    assert.equal(options.freeTier, true);
    return { model: "test/vision-model" };
  };
  openrouter.callOpenRouter = async (request) => { calls.push(request); return "Anuj wrote: Hello."; };
  const { readScreenMessages } = require(screenReaderPath);
  const result = await readScreenMessages({ targetApp: "whatsapp", question: "Read Anuj's latest message" });

  assert.deepEqual(focused, ["WhatsApp"]);
  assert.equal(result.status, "success");
  assert.equal(result.messages, "Anuj wrote: Hello.");
  assert.equal(result.screenshotPath, screenshotPath);
  assert.equal(calls[0].model, "test/vision-model");
  const parts = calls[0].messages[0].content;
  assert.match(parts[0].text, /Read Anuj's latest message/);
  if (process.platform === "win32") assert.match(parts[0].text, /WhatsApp Web/);
  assert.equal(parts[1].image_url.url, `data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString("base64")}`);
});

test("screen reader uses a screenshot supplied by the paired desktop and its window list", async (t) => {
  const calls = [];
  t.after(restore);
  system.takeScreenshot = async () => { throw new Error("Hosted analysis must use the paired PC capture."); };
  childProcess.execFile = (...args) => { args.at(-1)(null, "", ""); };
  openrouter.isFreeTierAccount = () => false;
  registry.getModelForCategory = () => ({ model: "test/vision-model" });
  openrouter.callOpenRouter = async (request) => { calls.push(request); return "A browser window is open."; };
  const { readScreenText } = require(screenReaderPath);
  const imageBuffer = Buffer.from([137, 80, 78, 71]);
  const result = await readScreenText({ question: "What error is visible?" }, {
    imageBuffer,
    activeWindows: '- msedge: "SIA production"',
  });

  assert.equal(result.status, "success");
  assert.equal(result.screenContent, "A browser window is open.");
  assert.match(calls[0].messages[0].content[0].text, /What error is visible/);
  assert.match(calls[0].messages[0].content[0].text, /SIA production/);
  assert.equal(calls[0].messages[0].content[1].image_url.url, `data:image/png;base64,${imageBuffer.toString("base64")}`);
  assert.equal(Object.hasOwn(result, "screenshotPath"), false);
  assert.equal(calls[0].max_tokens, 450);
});

test("screen reader fails instead of sending a fake image when the captured file is missing", async (t) => {
  const calls = [];
  t.after(restore);
  system.takeScreenshot = async () => ({ screenshot: path.join(os.tmpdir(), "sia-screen-does-not-exist.png") });
  openrouter.callOpenRouter = async (request) => { calls.push(request); return "should not run"; };
  const { readScreenText } = require(screenReaderPath);
  await assert.rejects(readScreenText({ question: "What error is visible?" }), /Could not read the captured screen image/);
  assert.deepEqual(calls, []);
});

test("screen reader fails clearly when screenshot capture returns no image", async (t) => {
  t.after(restore);
  system.takeScreenshot = async () => ({ screenshot: null });
  const { readScreenText } = require(screenReaderPath);
  await assert.rejects(readScreenText(), /Failed to capture screen image/);
});
