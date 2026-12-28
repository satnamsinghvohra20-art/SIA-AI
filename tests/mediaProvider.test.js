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
  assert.equal(edit.body.mode, "edit");
  assert.equal(edit.body.duration, "auto");
  assert.equal(edit.body.ratio, undefined, "the source video edit keeps its original framing");
});

test("media requests validate prompts, file MIME types, and size bounds", () => {
  assert.throws(() => buildRequest({ kind: "image", action: "generate", prompt: " ", ratio: "1024:1024" }), MediaProviderError);
  assert.throws(() => buildRequest({ kind: "image", action: "edit", prompt: "edit", ratio: "1024:1024", imageDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }), /valid PNG/);
  assert.throws(() => buildRequest({ kind: "video", action: "edit", prompt: "edit", videoDataUrl: `data:video/mp4;base64,${"a".repeat(5 * 1024 * 1024)}` }), /under 3.3 MB/);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const prompt = { kind: "image", action: "generate", prompt: "a calm landscape", ratio: "1920:1088" };

test("free mode supports no-key image generation and returns a ready downloadable image", async () => {
  let requestedUrl;
  let requestedHeaders;
  const provider = createMediaProvider({ fetchImpl: async (url, options) => {
    requestedUrl = new URL(url);
    requestedHeaders = options.headers;
    return new Response(png, { headers: { "Content-Type": "Image/PNG; charset=binary" } });
  } });
  assert.equal(provider.configured, true);
  assert.equal(provider.providerName, "Pollinations free");
  assert.equal(provider.freeMode, true);
  const submitted = await provider.submit({ kind: "image", action: "generate", prompt: "a calm landscape", ratio: "1920:1088" }, "owner-a");
  assert.equal(requestedUrl.hostname, "image.pollinations.ai");
  assert.equal(requestedHeaders.Accept, "*/*", "rate limits should be returned as machine-readable responses, not image banners");
  assert.equal(decodeURIComponent(requestedUrl.pathname.split("/").at(-1)), "a calm landscape");
  assert.equal(requestedUrl.searchParams.get("safe"), "true");
  assert.deepEqual(submitted.estimatedCost, { credits: 0 });
  assert.equal(submitted.ready, true);
  assert.equal((await provider.status(submitted.id, "owner-a")).ready, true);
  const output = await provider.download(submitted.id, "owner-a");
  assert.equal(output.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await output.arrayBuffer()), png);
  await assert.rejects(provider.download(submitted.id, "owner-b"), (error) => error.code === "MEDIA_OUTPUT_NOT_READY");
  await assert.rejects(createMediaProvider().download(submitted.id, "owner-a"), { code: "MEDIA_OUTPUT_NOT_READY" });
});

test("free image results reject disguised error pages, incomplete files and active content", async () => {
  for (const [type, body] of [
    ["image/jpeg", "<html>Access denied</html>"], ["image/jpeg", png],
    ["image/png", png.subarray(0, -1)], ["image/webp", "RIFF"],
    ["image/svg+xml", "<svg/>"], ["image/png", null],
  ]) {
    const provider = createMediaProvider({ fetchImpl: async () => new Response(body, { headers: { "Content-Type": type } }) });
    await assert.rejects(provider.submit(prompt, "owner"), { code: "FREE_IMAGE_INVALID_RESPONSE" });
  }
});

test("free images enforce the size limit before and during streaming", async () => {
  for (const declared of [true, false]) {
    let canceled = false;
    const source = new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { canceled = true; },
    });
    const provider = createMediaProvider({ fetchImpl: async () => new Response(source, {
      headers: { "Content-Type": "image/png", ...(declared ? { "Content-Length": 9000000 } : {}) },
    }) });
    await assert.rejects(provider.submit(prompt, "owner"), { code: "FREE_IMAGE_SIZE_INVALID" });
    assert.equal(canceled, true);
  }
});

test("the 32 MiB image cache evicts the oldest result to admit a fifth 8 MiB result", async () => {
  // Only exercising the byte budget and container markers here, without decoding an image.
  const frame = Buffer.alloc(8 * 1024 * 1024);
  frame.set([0xff, 0xd8, 0xff]);
  frame.set([0xff, 0xd9], frame.length - 2);
  const provider = createMediaProvider({ fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(frame); controller.close(); },
  }), { headers: { "Content-Type": "image/jpeg" } }) });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await provider.submit(prompt, "owner")).id);
  await assert.rejects(provider.download(ids[0], "owner"), { code: "MEDIA_OUTPUT_NOT_READY" });
  for (const id of ids.slice(1)) assert.equal((await provider.status(id, "owner")).ready, true);
});

test("temporary free media expires and is inaccessible to both status and download", async t => {
  const start = Date.now();
  const provider = createMediaProvider({ fetchImpl: async () => new Response(png, { headers: { "Content-Type": "image/png" } }) });
  const { id } = await provider.submit(prompt, "owner");
  t.mock.method(Date, "now", () => start + 49 * 60 * 60 * 1000);
  await assert.rejects(provider.download(id, "owner"), { code: "MEDIA_OUTPUT_NOT_READY" });
  await assert.rejects(provider.status(id, "owner"), { code: "MEDIA_TASK_NOT_FOUND" });
});

test("free mode rejects video and edit features without calling a paid provider", async () => {
  const provider = createMediaProvider({ fetchImpl: async () => assert.fail("unsupported work must not call a provider") });
  await assert.rejects(
    provider.submit({ kind: "video", action: "generate", prompt: "a landscape", ratio: "1280:720", duration: 5 }, "owner-a"),
    (error) => error.code === "FREE_MEDIA_UNSUPPORTED" && /video generation.*disabled/i.test(error.message),
  );
  await assert.rejects(
    provider.submit({ kind: "image", action: "edit", prompt: "edit image", ratio: "1024:1024", imageDataUrl }, "owner-a"),
    (error) => error.code === "FREE_MEDIA_UNSUPPORTED",
  );
});

test("free image rate limits return a clear wait message", async () => {
  const provider = createMediaProvider({ fetchImpl: async () => new Response("limited", {
    status: 402,
    headers: { "Retry-After": "45", "Content-Type": "text/plain" },
  }) });
  await assert.rejects(
    provider.submit({ kind: "image", action: "generate", prompt: "a landscape", ratio: "1024:1024" }, "owner-a"),
    (error) => error.code === "FREE_IMAGE_RATE_LIMITED" && /45 seconds/.test(error.message),
  );
});

test("free image rate limits read retry delays from the provider's 402 JSON body", async () => {
  let providerCalls = 0;
  const provider = createMediaProvider({ fetchImpl: async () => {
    providerCalls += 1;
    return Response.json({
      status: 402,
      success: false,
      error: { code: "FREE_LIMIT", message: "Free limit reached. Retry after 18s." },
    }, { status: 402 });
  } });
  const input = { kind: "image", action: "generate", prompt: "a landscape", ratio: "1024:1024" };
  await assert.rejects(
    provider.submit(input, "owner-a"),
    (error) => error.code === "FREE_IMAGE_RATE_LIMITED" && /Wait 18 seconds/.test(error.message),
  );
  await assert.rejects(
    provider.submit(input, "owner-b"),
    (error) => error.code === "FREE_IMAGE_RATE_LIMITED" && /Wait 18 seconds/.test(error.message),
  );
  assert.equal(providerCalls, 1, "the provider cooldown should avoid sending repeat requests during the limit window");
});

test("free image service outages report the provider retry hint instead of blaming the prompt", async () => {
  const provider = createMediaProvider({ fetchImpl: async () => Response.json({
    error: { code: "SERVICE_UNAVAILABLE", message: "The Classic API is at its limit right now. Retry after 10s." },
  }, { status: 503 }) });
  await assert.rejects(
    provider.submit({ kind: "image", action: "generate", prompt: "a landscape", ratio: "1024:1024" }, "owner-a"),
    (error) => error.code === "FREE_IMAGE_RATE_LIMITED" && /10 seconds/.test(error.message),
  );
});

test("missing Runway credentials disable explicitly selected paid media without network access", async () => {
  const provider = createMediaProvider({ apiKey: "", providerMode: "runway", fetchImpl: async () => assert.fail("provider must not be called") });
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
  const provider = createMediaProvider({ apiKey: "test-key", providerMode: "runway", fetchImpl });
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
