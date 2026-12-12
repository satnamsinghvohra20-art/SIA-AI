const test = require("node:test");
const assert = require("node:assert/strict");
const { detectMediaIntent } = require("../server/mediaIntent");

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
});

test("normal discussion about creating media stays in ordinary chat", () => {
  assert.equal(detectMediaIntent("How does image generation work?"), null);
  assert.equal(detectMediaIntent("Write a prompt about a lion"), null);
  assert.equal(detectMediaIntent("hello"), null);
});
