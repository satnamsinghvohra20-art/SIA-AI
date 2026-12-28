const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const system = require("../server/deviceControl/handlers/system");
const openrouterClient = require("../server/openrouterClient");

let providerResponse = null;
let providerError = null;
let providerCalls = 0;
let lastProviderRequest = null;
const originalTakeScreenshot = system.takeScreenshot;
const originalCallOpenRouter = openrouterClient.callOpenRouter;
const originalLog = console.log;

openrouterClient.callOpenRouter = async (request) => {
  providerCalls += 1;
  lastProviderRequest = request;
  if (providerError) throw providerError;
  return providerResponse;
};

const { groundElementCoordinates, verifyActionResult } = require("../server/deviceControl/visionGrounding");

test.after(() => {
  system.takeScreenshot = originalTakeScreenshot;
  openrouterClient.callOpenRouter = originalCallOpenRouter;
  console.log = originalLog;
});

test.beforeEach(() => {
  providerResponse = null;
  providerError = null;
  providerCalls = 0;
  lastProviderRequest = null;
  system.takeScreenshot = originalTakeScreenshot;
  console.log = originalLog;
});

async function useScreenshot(t, behavior = null) {
  if (behavior) {
    system.takeScreenshot = behavior;
    return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-vision-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "screen.png");
  await fs.writeFile(file, makePng(640, 480));
  system.takeScreenshot = async () => ({ ok: true, file });
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

function makePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const scanlines = Buffer.alloc(height * (1 + width * 4)); // filter byte + transparent pixels
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("vision grounding returns a generic failure without logging screenshot paths or provider details", async (t) => {
  const lines = [];
  system.takeScreenshot = async () => { throw new Error("C:\\Users\\satna\\private-screen.png API token secret-value"); };
  console.log = (line) => lines.push(String(line));

  const result = await groundElementCoordinates({ targetDescription: "private UI target" });

  assert.equal(result.ok, false);
  assert.equal(result.code, "VISION_GROUNDING_FAILED");
  assert.match(result.error, /could not inspect the current screen/i);
  assert.equal(providerCalls, 0);
  assert.doesNotMatch(JSON.stringify(result) + lines.join("\n"), /private-screen|secret-value|private UI target/);
});

test("vision grounding returns rounded coordinates only when they fit the captured screen", async (t) => {
  await useScreenshot(t);
  providerResponse = '{"found":true,"x":120.6,"y":31,"confidence":0.9,"element_label":"Search","reasoning":"Center of the control."}';

  const result = await groundElementCoordinates({ targetDescription: "Search button" });

  assert.deepEqual(result, {
    ok: true,
    found: true,
    x: 121,
    y: 31,
    confidence: 0.9,
    element_label: "Search",
    reasoning: "Center of the control.",
  });
  assert.equal(providerCalls, 1);
  assert.match(lastProviderRequest.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
});

test("vision grounding fails when the target was not found or the result is malformed", async (t) => {
  await useScreenshot(t);
  providerResponse = '{"found":false,"x":0,"y":0,"confidence":0.1,"element_label":"","reasoning":"Not visible."}';
  assert.equal((await groundElementCoordinates({ targetDescription: "Continue button" })).ok, false);

  providerResponse = "No JSON coordinates were returned.";
  assert.equal((await groundElementCoordinates({ targetDescription: "Continue button" })).ok, false);
});

test("vision grounding rejects out-of-bounds and non-numeric coordinates", async (t) => {
  await useScreenshot(t);
  providerResponse = '{"found":true,"x":640,"y":30,"confidence":0.8,"element_label":"Search","reasoning":"At the edge."}';
  assert.equal((await groundElementCoordinates({ targetDescription: "Search button" })).ok, false);

  providerResponse = '{"found":true,"x":"12","y":30,"confidence":0.8,"element_label":"Search","reasoning":"Bad coordinate type."}';
  assert.equal((await groundElementCoordinates({ targetDescription: "Search button" })).ok, false);

  providerResponse = '{"found":true,"x":12,"y":30,"confidence":1.4,"element_label":"Search","reasoning":"Bad confidence."}';
  assert.equal((await groundElementCoordinates({ targetDescription: "Search button" })).ok, false);
});

test("vision grounding validates its target description and screenshot format before inference", async (t) => {
  assert.equal((await groundElementCoordinates({ targetDescription: "  " })).ok, false);
  await useScreenshot(t);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-vision-invalid-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "not-a-png.png");
  await fs.writeFile(file, "not a PNG");
  system.takeScreenshot = async () => ({ ok: true, file });
  assert.equal((await groundElementCoordinates({ targetDescription: "Search button" })).ok, false);
  assert.equal(providerCalls, 0);
});

test("verification requires a valid screenshot and explicit provider result", async (t) => {
  system.takeScreenshot = async () => ({ ok: false });
  const noScreenshot = await verifyActionResult({ expectedOutcome: "The document is open" });
  assert.equal(noScreenshot.ok, false);
  assert.equal(noScreenshot.verified, false);
  assert.equal(providerCalls, 0);

  await useScreenshot(t);
  providerResponse = '{"verified":true,"observation":"The document window is visible."}';
  assert.deepEqual(await verifyActionResult({ expectedOutcome: "The document is open" }), {
    ok: true,
    verified: true,
    observation: "The document window is visible.",
  });

  providerResponse = '{"verified":false,"observation":"The document is not visible."}';
  const notVerified = await verifyActionResult({ expectedOutcome: "The document is open" });
  assert.equal(notVerified.ok, false);
  assert.equal(notVerified.verified, false);
});

test("verification fails closed on unreadable images, invalid JSON, and provider errors", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-vision-fail-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const badFile = path.join(directory, "bad.png");
  await fs.writeFile(badFile, "not a PNG");
  system.takeScreenshot = async () => ({ ok: true, file: badFile });
  const unreadable = await verifyActionResult({ expectedOutcome: "A message was sent" });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.verified, false);

  await useScreenshot(t);
  providerResponse = "not valid JSON";
  const malformed = await verifyActionResult({ expectedOutcome: "A message was sent" });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.verified, false);

  providerError = new Error("provider detail must not leak");
  const unavailable = await verifyActionResult({ expectedOutcome: "A message was sent" });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.verified, false);
  assert.doesNotMatch(JSON.stringify(unavailable), /provider detail/);
});

test("verification rejects missing outcome text and malformed provider fields", async (t) => {
  const invalidOutcome = await verifyActionResult({ expectedOutcome: "" });
  assert.equal(invalidOutcome.ok, false);
  assert.equal(providerCalls, 0);

  await useScreenshot(t);
  providerResponse = '{"verified":"true","observation":"Looks done."}';
  const malformed = await verifyActionResult({ expectedOutcome: "The item is in the cart" });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.verified, false);
});
