const test = require("node:test");
const assert = require("node:assert/strict");
const { createMediaProvider, buildRequest, MediaProviderError } = require("../server/mediaProvider");

const taskId = "123e4567-e89b-42d3-a456-426614174000";
const imageDataUrl = "data:image/png;base64,aGVsbG8=";
const videoDataUrl = "data:video/mp4;base64,aGVsbG8=";

test("image requests use premium text-to-image and reference-image edit routes", () => {
  const generation = buildRequest({ kind: "image", action: "generate", prompt: "a red fox", ratio: "1024:1024" });
  assert.equal(generation.endpoint, "/text_to_image");
  assert.equal(generation.body.model, "gpt_image_2_6_sunburst");
  assert.equal(generation.body.promptText, "a red fox");

  const edit = buildRequest({ kind: "image", action: "edit", prompt: "make the sky golden", ratio: "1920:1088", imageDataUrl });
  assert.equal(edit.endpoint, "/text_to_image");
  assert.equal(edit.body.model, "gen4_image");
  assert.deepEqual(edit.body.referenceImages, [{ uri: imageDataUrl, tag: "Source" }]);
  assert.match(edit.body.promptText, /@Source/);
});

test("video requests support text, image animation, and source-video edits", () => {
  const text = buildRequest({ kind: "video", action: "generate", prompt: "a sailboat at sunset", ratio: "1280:720", duration: 5 });
  assert.equal(text.endpoint, "/text_to_video");
  assert.equal(text.body.model, "seedance2_5");

  const animate = buildRequest({ kind: "video", action: "generate", prompt: "slow camera drift", ratio: "720:1280", duration: 10, imageDataUrl });
  assert.equal(animate.endpoint, "/image_to_video");
  assert.equal(animate.body.promptImage, imageDataUrl);

  const edit = buildRequest({ kind: "video", action: "edit", prompt: "change the scene to sunrise", videoDataUrl });
  assert.equal(edit.endpoint, "/video_to_video");
  assert.equal(edit.body.videoUri, videoDataUrl);
});

test("media requests validate prompts, file MIME types, and size bounds", () => {
  assert.throws(() => buildRequest({ kind: "image", action: "generate", prompt: " ", ratio: "1024:1024" }), MediaProviderError);
  assert.throws(() => buildRequest({ kind: "image", action: "edit", prompt: "edit", ratio: "1024:1024", imageDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }), /valid PNG/);
  assert.throws(() => buildRequest({ kind: "video", action: "edit", prompt: "edit", videoDataUrl: `data:video/mp4;base64,${"a".repeat(5 * 1024 * 1024)}` }), /under 3.3 MB/);
});

test("missing Runway credentials disable paid media jobs without network access", async () => {
  const provider = createMediaProvider({ apiKey: "", fetchImpl: async () => assert.fail("provider must not be called") });
  assert.equal(provider.configured, false);
  await assert.rejects(
    provider.submit({ kind: "image", action: "generate", prompt: "landscape", ratio: "1920:1088" }, "owner-a"),
    (error) => error.code === "MEDIA_PROVIDER_NOT_CONFIGURED" && error.status === 503,
  );
});

test("provider jobs are polled and bound to the session that created them", async () => {
  const calls = [];
  let statusCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/text_to_image")) return Response.json({ id: taskId, estimatedCost: { credits: 1 } });
    if (url.endsWith(`/tasks/${taskId}`)) {
      statusCalls += 1;
      return Response.json(statusCalls === 1
        ? { id: taskId, status: "RUNNING", progress: 55 }
        : { id: taskId, status: "SUCCEEDED", output: ["https://media.example.cloudfront.net/result.png"] });
    }
    if (url === "https://media.example.cloudfront.net/result.png") {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
    }
    throw new Error(`Unexpected provider URL ${url}`);
  };
  const provider = createMediaProvider({ apiKey: "test-key", fetchImpl });
  const submitted = await provider.submit({ kind: "image", action: "generate", prompt: "landscape", ratio: "1920:1088" }, "owner-a");
  assert.deepEqual(submitted, { id: taskId, estimatedCost: { credits: 1 } });
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
  assert.equal(calls[0].options.headers["X-Runway-Version"], "2024-11-06");
  assert.deepEqual(await provider.status(taskId, "owner-a"), { id: taskId, status: "RUNNING", progress: 55, ready: false, failed: false, error: null, kind: "image" });
  await assert.rejects(provider.status(taskId, "owner-b"), (error) => error.code === "MEDIA_TASK_NOT_FOUND");
  assert.equal((await provider.status(taskId, "owner-a")).ready, true);
  const output = await provider.download(taskId, "owner-a");
  assert.equal(output.headers.get("content-type"), "image/png");
  await assert.rejects(provider.download(taskId, "owner-b"), (error) => error.code === "MEDIA_OUTPUT_NOT_READY");
});
