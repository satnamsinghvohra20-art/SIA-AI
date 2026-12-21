const test = require("node:test");
const assert = require("node:assert/strict");
const { readProviderStream } = require("../server/providerStream");
const { getChatError } = require("../server/chatErrors");

async function collect(body, options) {
  const events = [];
  for await (const event of readProviderStream(body, options)) events.push(event);
  return events;
}

test("output limits and content filters are failures even with text and a DONE marker", async () => {
  for (const [reason, code, status] of [["length", "AI_RESPONSE_TRUNCATED", 502], ["content_filter", "AI_RESPONSE_FILTERED", 422]]) {
    const body = new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: "unfinished" }, finish_reason: reason }] }) + '\n\ndata: [DONE]\n\n').body;
    await assert.rejects(collect(body), error => {
      assert.equal(error.code, code);
      assert.equal(getChatError(error).status, status);
      return true;
    });
    assert.equal(body.locked, false);
  }
});

test("a stalled provider or cancelled request releases the pending reader", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    let cancellations = 0;
    const body = new ReadableStream({ cancel() { cancellations++; } });
    const result = collect(body, { signal: controller.signal, idleMs: abort ? 5000 : 20 });
    if (abort) controller.abort();
    await assert.rejects(result, abort ? { name: "AbortError" } : { code: "INCOMPLETE_STREAM" });
    assert.equal(cancellations, 1);
    assert.equal(body.locked, false);
  }
});

test("a provider completion marker finishes even when its connection stays open", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[]}\n\ndata: [DONE]\n\n'));
    },
  });
  assert.deepEqual(await collect(body, { idleMs: 250 }), [{ choices: [] }]);
  assert.equal(body.locked, false);
});

test("the last finish event can end at EOF and split UTF-8 bytes stay intact", async () => {
  const event = { choices: [{ delta: { content: "Hi 🎤" }, finish_reason: "stop" }] };
  const body = new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode("data:" + JSON.stringify(event));
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  assert.deepEqual(await collect(body), [event]);
});

test("a malformed or failed response cannot be reported as complete", async () => {
  for (const line of ["{invalid", '{"choices":[{"finish_reason":"error"}]}']) {
    const body = new Response("data: " + line + "\n\ndata: [DONE]\n").body;
    await assert.rejects(collect(body), error => {
      const publicError = getChatError(error);
      assert.equal(publicError.status, 502);
      assert.match(publicError.message, /before SIA finished/);
      return publicError.code === "INCOMPLETE_STREAM";
    });
  }
});
