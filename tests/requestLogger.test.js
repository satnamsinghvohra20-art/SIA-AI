const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createRequestLogger } = require("../server/requestLogger");

test("request logger returns a correlation id and logs route/status/duration without query or body", () => {
  const events = [];
  let time = 100;
  const req = { method: "POST", path: "/api/chat", originalUrl: "/api/chat?message=private", body: { message: "private" }, route: { path: "/api/chat" }, baseUrl: "" };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.setHeader = (name, value) => { res[name] = value; };
  let nextCalled = false;
  createRequestLogger({ log: (line) => events.push(JSON.parse(line)), now: () => time })(req, res, () => { nextCalled = true; });
  time += 42;
  res.emit("finish");

  assert.equal(nextCalled, true);
  assert.match(req.requestId, /^[a-f0-9-]{36}$/i);
  assert.equal(res["X-SIA-Request-Id"], req.requestId);
  assert.deepEqual(events, [{
    event: "http_request",
    requestId: req.requestId,
    method: "POST",
    path: "/api/chat",
    status: 200,
    durationMs: 42,
  }]);
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test("unmatched request paths never record private path segments", () => {
  const events = [];
  const res = new EventEmitter();
  res.statusCode = 404;
  res.setHeader = () => {};
  createRequestLogger({ log: line => events.push(JSON.parse(line)) })(
    { method: "GET", path: "/unknown/private-export-name" }, res, () => {});
  res.emit("finish");
  assert.equal(events[0].path, "[unmatched]");
  assert.doesNotMatch(JSON.stringify(events), /private-export-name/);
});
