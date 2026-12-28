const test = require("node:test");
const assert = require("node:assert/strict");
const { detectMediaIntent, buildMediaIntentAnswer, prepareMediaIntent } = require("../server/mediaIntent");

test("chat media intent recognizes image, video, and edit requests", () => {
  assert.deepEqual(detectMediaIntent("Make me a lion image"), {
    kind: "image", action: "generate", prompt: "Make me a lion image",
  });
  assert.deepEqual(detectMediaIntent("Generate a 5-second mountain video"), {
    kind: "video", action: "generate", prompt: "Generate a 5-second mountain video",
  });
  assert.deepEqual(detectMediaIntent("Edit this photo and remove the background"), {
    kind: "image", action: "edit", prompt: "Edit this photo and remove the background",
  });
  assert.deepEqual(detectMediaIntent("GENERATE IMAGE OF LION"), {
    kind: "image", action: "generate", prompt: "GENERATE IMAGE OF LION",
  });
});

test("media intent recognizes plural and casual image and video wording", () => {
  for (const [prompt, kind, action] of [
    ["Make me some images of a lion", "image", "generate"],
    ["Create a few pics of my dog", "image", "generate"],
    ["Make a simple geometric blue star icon", "image", "generate"],
    ["Design a profile avatar for SIA", "image", "generate"],
    ["Create a green banner for my shop", "image", "generate"],
    ["Edit these photos and remove the background", "image", "edit"],
    ["Remove the background from this image", "image", "edit"],
    ["Generate short videos of a mountain", "video", "generate"],
    ["Make some animations for the launch", "video", "generate"],
  ]) {
    assert.deepEqual(detectMediaIntent(prompt), { kind, action, prompt });
  }
});

test("free image chat requests generate immediately and return the ready task", async () => {
  let submitted;
  const provider = {
    freeMode: true,
    submit: async (input, ownerId) => {
      submitted = { input, ownerId };
      return { id: "free-image-task", ready: true, free: true, estimatedCost: { credits: 0 } };
    },
  };
  const result = await prepareMediaIntent("GENERATE IMAGE OF LION", provider, "owner-1");
  assert.deepEqual(submitted, {
    input: { kind: "image", action: "generate", prompt: "GENERATE IMAGE OF LION", ratio: "1024:1024" },
    ownerId: "owner-1",
  });
  assert.equal(result.generated, true);
  assert.equal(result.intent.taskId, "free-image-task");
  assert.equal(result.intent.ready, true);
  assert.match(result.answer, /generated your image/i);
});

test("free image provider failures are reported without claiming a result", async () => {
  const result = await prepareMediaIntent("Generate a tiger image", {
    freeMode: true,
    submit: async () => { throw new Error("The free image service is rate-limiting requests."); },
  }, "owner-1");
  assert.equal(result.generated, false);
  assert.equal(result.intent.generated, false);
  assert.match(result.answer, /could not generate it.*rate-limiting/i);
  assert.doesNotMatch(result.answer, /generated your image/i);
});

test("normal discussion about creating media stays in ordinary chat", () => {
  assert.equal(detectMediaIntent("How does image generation work?"), null);
  assert.equal(detectMediaIntent("Write a prompt about a lion"), null);
  assert.equal(detectMediaIntent("hello"), null);
});

test("free image intent explains the no-key, rate-limited path without implying credits", () => {
  const answer = buildMediaIntentAnswer(
    { kind: "image", action: "generate" },
    { configured: true, freeMode: true, providerName: "Pollinations free" },
  );
  assert.match(answer, /no-key free mode/i);
  assert.match(answer, /rate-limited/i);
  assert.match(answer, /Pollinations/);
  assert.doesNotMatch(answer, /provider credits/i);
});

test("free video and edit intents disclose that generation is unavailable", () => {
  for (const intent of [
    { kind: "video", action: "generate" },
    { kind: "image", action: "edit" },
  ]) {
    const answer = buildMediaIntentAnswer(intent, { configured: true, freeMode: true });
    assert.match(answer, /disabled/i);
    assert.match(answer, /does not include a local media generator/i);
    assert.doesNotMatch(answer, /local video model|local image editor/i);
  }
});

test("paid and unconfigured media modes clearly disclose provider cost and setup", () => {
  const paid = buildMediaIntentAnswer(
    { kind: "video", action: "generate" },
    { configured: true, freeMode: false, providerName: "Runway" },
  );
  assert.match(paid, /Runway/);
  assert.match(paid, /may use provider credits/i);
  assert.match(paid, /review its pricing/i);

  const unconfigured = buildMediaIntentAnswer(
    { kind: "video", action: "generate" },
    { configured: false, freeMode: false, providerName: "Runway" },
  );
  assert.match(unconfigured, /not configured/i);
  assert.match(unconfigured, /new images only/i);
});
