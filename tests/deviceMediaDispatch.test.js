const test = require("node:test");
const assert = require("node:assert/strict");
const { dispatchDeviceMediaIntent } = require("../server/deviceControl/mediaDispatch");

test("Device Control routes a free image request to Media Studio with a ready result", async () => {
  let submitted;
  const result = await dispatchDeviceMediaIntent("GENERATE IMAGE OF LION", {
    ownerId: "owner-1",
    mediaProvider: {
      freeMode: true,
      submit: async (input, ownerId) => {
        submitted = { input, ownerId };
        return { id: "free-device-image", ready: true, free: true };
      },
    },
  });

  assert.deepEqual(submitted, {
    input: { kind: "image", action: "generate", prompt: "GENERATE IMAGE OF LION", ratio: "1024:1024" },
    ownerId: "owner-1",
  });
  assert.equal(result.status, "done");
  assert.equal(result.mediaIntent.kind, "image");
  assert.equal(result.mediaIntent.taskId, "free-device-image");
  assert.equal(result.mediaIntent.ready, true);
  assert.equal(result.log[0].type, "final");
});

test("Device Control reports provider failures without claiming image completion", async () => {
  const result = await dispatchDeviceMediaIntent("Make a tiger picture", {
    ownerId: "owner-1",
    mediaProvider: {
      freeMode: true,
      submit: async () => { throw new Error("service limit reached"); },
    },
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /could not generate it.*service limit reached/i);
  assert.equal(result.mediaIntent.generated, false);
  assert.equal(result.log[0].type, "error");
});

test("Device Control routes plural image requests to Media Studio", async () => {
  let submitted;
  const result = await dispatchDeviceMediaIntent("Make me some images of a lion", {
    ownerId: "owner-1",
    mediaProvider: {
      freeMode: true,
      submit: async (input, ownerId) => {
        submitted = { input, ownerId };
        return { id: "plural-free-image", ready: true, free: true };
      },
    },
  });

  assert.equal(submitted.input.prompt, "Make me some images of a lion");
  assert.equal(submitted.ownerId, "owner-1");
  assert.equal(result.mediaIntent.kind, "image");
  assert.equal(result.mediaIntent.action, "generate");
  assert.equal(result.mediaIntent.taskId, "plural-free-image");
});

test("Device Control recognizes an icon request and returns the generated media task", async () => {
  let submitted;
  const result = await dispatchDeviceMediaIntent("Make a simple geometric blue star icon", {
    ownerId: "owner-1",
    mediaProvider: {
      freeMode: true,
      submit: async (input, ownerId) => {
        submitted = { input, ownerId };
        return { id: "free-icon-task", ready: true, free: true };
      },
    },
  });

  assert.equal(submitted.input.kind, "image");
  assert.equal(submitted.input.action, "generate");
  assert.equal(submitted.input.prompt, "Make a simple geometric blue star icon");
  assert.equal(submitted.ownerId, "owner-1");
  assert.equal(result.status, "done");
  assert.equal(result.mediaIntent.taskId, "free-icon-task");
  assert.equal(result.mediaIntent.ready, true);
});

test("non-media Device Control instructions remain with the device agent", async () => {
  const result = await dispatchDeviceMediaIntent("Open Calculator", {
    mediaProvider: { submit: async () => assert.fail("must not submit media") },
  });
  assert.equal(result, null);
});
