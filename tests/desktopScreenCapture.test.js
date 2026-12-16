const assert = require("node:assert/strict");
const test = require("node:test");
const { captureScreenForAnalysis } = require("../desktop-companion/screenCapture");

test("desktop screen capture focuses the requested app and returns image plus active windows", async () => {
  const calls = [];
  const bytes = Buffer.from("png-bytes");
  const result = await captureScreenForAnalysis({
    targetApp: "whatsapp",
    system: {
      focusExistingWindow: async (windowName) => { calls.push(["focus", windowName]); },
      takeScreenshot: async () => ({ screenshot: "temporary.png" }),
    },
    getActiveWindowSummary: async () => '- WhatsApp: "Anuj"',
    readFile: async (file) => { calls.push(["read", file]); return bytes; },
    removeFile: async (file) => { calls.push(["remove", file]); },
  });

  assert.deepEqual(calls, [
    ["focus", "WhatsApp"],
    ["read", "temporary.png"],
    ["remove", "temporary.png"],
  ]);
  assert.deepEqual(result, {
    imageBase64: bytes.toString("base64"),
    mimeType: "image/png",
    activeWindows: '- WhatsApp: "Anuj"',
  });
});

test("desktop screen capture rejects oversized images and still removes the temporary file", async () => {
  const removed = [];
  await assert.rejects(captureScreenForAnalysis({
    system: { takeScreenshot: async () => ({ screenshot: "large.png" }) },
    readFile: async () => Buffer.from("too big"),
    removeFile: async (file) => { removed.push(file); },
    maxBytes: 3,
  }), /screen-reading limit/);
  assert.deepEqual(removed, ["large.png"]);
});

test("desktop screen capture rejects a missing screenshot", async () => {
  await assert.rejects(captureScreenForAnalysis({
    system: { takeScreenshot: async () => ({ screenshot: null }) },
  }), /Failed to capture the desktop screen/);
});
