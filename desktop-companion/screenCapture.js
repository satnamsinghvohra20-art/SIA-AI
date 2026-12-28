const fs = require("node:fs/promises");
const { MAX_SCREEN_CAPTURE_BYTES } = require("../server/deviceControl/companionProtocol");

async function captureScreenForAnalysis({
  targetApp = "",
  system,
  getActiveWindowSummary = async () => "",
  readFile = fs.readFile,
  removeFile = fs.unlink,
  maxBytes = MAX_SCREEN_CAPTURE_BYTES,
} = {}) {
  if (!system || typeof system.takeScreenshot !== "function") {
    throw new Error("The desktop screenshot service is unavailable.");
  }
  const app = String(targetApp || "").toLowerCase();
  const targetWindow = app.includes("whatsapp") ? "WhatsApp"
    : app.includes("edge") || app.includes("browser") ? "Edge"
      : app.includes("instagram") ? "Instagram" : "";
  if (targetWindow && typeof system.focusExistingWindow === "function") {
    await system.focusExistingWindow(targetWindow).catch(() => {});
  }

  const capture = await system.takeScreenshot();
  if (!capture?.screenshot) throw new Error("Failed to capture the desktop screen for analysis.");
  try {
    const image = await readFile(capture.screenshot);
    if (!image.length) throw new Error("The desktop companion returned an empty screenshot image.");
    if (image.length > maxBytes) {
      throw new Error(`The screenshot is ${Math.ceil(image.length / 1024 / 1024)} MB; SIA's screen-reading limit is ${maxBytes / 1024 / 1024} MB.`);
    }
    return {
      imageBase64: image.toString("base64"),
      mimeType: "image/png",
      activeWindows: await getActiveWindowSummary(),
    };
  } finally {
    await removeFile(capture.screenshot).catch(() => {});
  }
}

module.exports = { captureScreenForAnalysis };
