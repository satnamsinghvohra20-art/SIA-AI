const test = require("node:test");
const assert = require("node:assert/strict");
const system = require("../server/deviceControl/handlers/system");
const { groundElementCoordinates } = require("../server/deviceControl/visionGrounding");

test("vision grounding returns a generic failure without logging screenshot paths or provider details", async (t) => {
  const originalTakeScreenshot = system.takeScreenshot;
  const originalLog = console.log;
  const lines = [];
  t.after(() => {
    system.takeScreenshot = originalTakeScreenshot;
    console.log = originalLog;
  });

  system.takeScreenshot = async () => { throw new Error("C:\\Users\\satna\\private-screen.png API token secret-value"); };
  console.log = (line) => lines.push(String(line));
  const result = await groundElementCoordinates({ targetDescription: "private UI target" });

  assert.equal(result.ok, false);
  assert.equal(result.code, "VISION_GROUNDING_FAILED");
  assert.match(result.error, /could not inspect the current screen/i);
  assert.doesNotMatch(JSON.stringify(result) + lines.join("\n"), /private-screen|secret-value|private UI target/);
});
