const system = require("./handlers/system");
const { callOpenRouter, isFreeTierAccount } = require("../openrouterClient");
const { getModelForCategory } = require("../modelRegistry");
const fs = require("fs/promises");
const { logStructuredEvent } = require("../structuredLogger");

function getVisionModel() {
  return getModelForCategory("vision_fast", { freeTier: isFreeTierAccount() }).model;
}

function parseJsonObject(rawResponse) {
  if (typeof rawResponse !== "string") return null;
  const start = rawResponse.indexOf("{");
  const end = rawResponse.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    const value = JSON.parse(rawResponse.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function pngDimensions(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) return null;

  let offset = 8;
  let dimensions = null;
  let hasImageData = false;
  let hasEnd = false;
  let firstChunk = true;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) return null;
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (firstChunk) {
      if (type !== "IHDR" || length !== 13) return null;
      const width = buffer.readUInt32BE(dataStart);
      const height = buffer.readUInt32BE(dataStart + 4);
      if (!width || !height) return null;
      dimensions = { width, height };
      firstChunk = false;
    } else if (type === "IHDR") {
      return null;
    }

    if (type === "IDAT" && length > 0) hasImageData = true;
    offset += length + 12;
    if (type === "IEND") {
      if (length !== 0) return null;
      hasEnd = true;
      break;
    }
  }

  return dimensions && hasImageData && hasEnd ? dimensions : null;
}

function verificationFailure(note) {
  return { ok: false, verified: false, note, code: "VISION_VERIFICATION_FAILED" };
}

/**
 * Locates exact visual UI coordinates on the user's screen using high-resolution
 * screenshot analysis and vision models.
 */
async function groundElementCoordinates({ targetDescription } = {}) {
  const target = typeof targetDescription === "string" ? targetDescription.trim() : "";
  if (!target || target.length > 500) {
    return { ok: false, error: "Provide a screen element description under 500 characters." };
  }

  try {
    const shotResult = await system.takeScreenshot({});
    if (!shotResult?.ok || !shotResult?.file) {
      return { ok: false, error: "Could not capture screenshot for vision grounding." };
    }

    const imageBuffer = await fs.readFile(shotResult.file);
    const dimensions = pngDimensions(imageBuffer);
    if (!dimensions) {
      return { ok: false, error: "The captured screen image could not be read." };
    }
    const base64Image = `data:image/png;base64,${imageBuffer.toString("base64")}`;

    const prompt = `You are Sia's vision grounding sub-agent.
Analyze this computer screenshot to locate the UI element: "${target}".

Find the exact center pixel coordinates (X, Y) of the element on screen.
Return a JSON object ONLY with this schema:
{
  "found": true | false,
  "x": number,
  "y": number,
  "confidence": number (0 to 1),
  "element_label": string,
  "reasoning": string
}`;

    const rawResponse = await callOpenRouter({
      model: getVisionModel(),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: base64Image } },
          ],
        },
      ],
      max_tokens: 300,
      temperature: 0.1,
    });

    const parsed = parseJsonObject(rawResponse);
    if (!parsed || typeof parsed.found !== "boolean") {
      return { ok: false, error: "Vision model did not return valid screen coordinates." };
    }
    if (!parsed.found) {
      return { ok: false, found: false, error: "The requested screen element was not found." };
    }

    const { x, y, confidence } = parsed;
    if (typeof x !== "number" || !Number.isFinite(x)
      || typeof y !== "number" || !Number.isFinite(y)
      || x < 0 || y < 0 || x >= dimensions.width || y >= dimensions.height
      || typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      return { ok: false, error: "Vision model returned coordinates outside the captured screen." };
    }

    return {
      ok: true,
      found: true,
      x: Math.round(x),
      y: Math.round(y),
      confidence,
      element_label: typeof parsed.element_label === "string" ? parsed.element_label.slice(0, 160) : "",
      reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning.slice(0, 500) : "",
    };
  } catch (err) {
    logStructuredEvent("device.vision_grounding", { action: "analyze", status: "failed", code: err?.code || "VISION_GROUNDING_FAILED" });
    return { ok: false, error: "SIA could not inspect the current screen. Please retry or provide a screenshot.", code: "VISION_GROUNDING_FAILED" };
  }
}

/**
 * Verifies a UI action only when both screenshot capture and visual analysis
 * return a valid, explicit result. Missing evidence must never mean success.
 */
async function verifyActionResult({ expectedOutcome } = {}) {
  const expected = typeof expectedOutcome === "string" ? expectedOutcome.trim() : "";
  if (!expected || expected.length > 500) {
    return verificationFailure("Provide the expected screen outcome under 500 characters.");
  }

  try {
    const shotResult = await system.takeScreenshot({});
    if (!shotResult?.ok || !shotResult?.file) {
      return verificationFailure("Screenshot capture failed; the action was not verified.");
    }

    const imageBuffer = await fs.readFile(shotResult.file);
    if (!pngDimensions(imageBuffer)) {
      return verificationFailure("The captured screen image could not be read; the action was not verified.");
    }
    const base64Image = `data:image/png;base64,${imageBuffer.toString("base64")}`;

    const prompt = `You are Sia's action verification agent.
Look at this post-action screenshot and verify whether this expected outcome is visibly present:
"${expected}"

Return a JSON object ONLY:
{
  "verified": true | false,
  "observation": string (under 200 words)
}`;

    const rawResponse = await callOpenRouter({
      model: getVisionModel(),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: base64Image } },
          ],
        },
      ],
      max_tokens: 200,
      temperature: 0.1,
    });

    const parsed = parseJsonObject(rawResponse);
    if (!parsed || typeof parsed.verified !== "boolean" || typeof parsed.observation !== "string") {
      return verificationFailure("Vision model returned no valid verification; the action was not verified.");
    }

    const observation = parsed.observation.trim().slice(0, 1000);
    if (!observation) {
      return verificationFailure("Vision model returned no observation; the action was not verified.");
    }
    if (!parsed.verified) {
      return { ok: false, verified: false, observation };
    }
    return { ok: true, verified: true, observation };
  } catch {
    return verificationFailure("Visual verification was unavailable; the action was not verified.");
  }
}

module.exports = { groundElementCoordinates, verifyActionResult };
