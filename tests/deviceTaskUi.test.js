const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const appSource = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
const pollStart = appSource.indexOf("const DEVICE_TASK_POLL_INTERVAL_MS =");
const pollEnd = appSource.indexOf("\nif (deviceControlBtn)", pollStart);
assert.notEqual(pollStart, -1, "device task polling must exist");
assert.notEqual(pollEnd, -1, "device task polling should have a clear boundary");
const pollFunction = appSource.slice(pollStart, pollEnd);

function createPollContext(responses) {
  const requests = [];
  const applied = [];
  const notices = [];
  const context = {
    deviceCurrentTask: { taskId: "task-ui-1", status: "running", log: [] },
    fetch: async (url, options) => {
      requests.push({ url, options });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return {
        status: next.status ?? 200,
        ok: next.ok ?? (next.status === undefined || (next.status >= 200 && next.status < 300)),
        json: async () => next.snapshot || {},
      };
    },
    setTimeout: (callback) => { callback(); return 0; },
    applyTaskSnapshot: (snapshot) => {
      context.deviceCurrentTask = snapshot;
      applied.push(snapshot);
    },
    deviceLogLine: (...args) => notices.push(args),
    showLogin: () => { context.loginShown = true; },
    encodeURIComponent,
    Promise,
    Math,
  };
  return { context, requests, applied, notices };
}

test("device panel polls session task state and renders intermediate and final steps", async () => {
  const running = {
    taskId: "task-ui-1",
    status: "running",
    log: [{ type: "progress", content: "Calculator opened; checking the result." }],
  };
  const done = {
    taskId: "task-ui-1",
    status: "done",
    finalAnswer: "Calculator opened.",
    log: [
      ...running.log,
      { type: "final", content: "Calculator opened." },
    ],
  };
  const { context, requests, applied } = createPollContext([
    { snapshot: running },
    { snapshot: done },
  ]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ url }) => url === "/api/device/task/task-ui-1"));
  assert.ok(requests.every(({ options }) => options.cache === "no-store"));
  assert.deepEqual(applied.map((snapshot) => snapshot.status), ["running", "done"]);
  assert.equal(context.deviceCurrentTask.finalAnswer, "Calculator opened.");
});

test("a missing task record reports uncertainty instead of inviting a duplicate action", async () => {
  const { context, requests, applied } = createPollContext([{ status: 404 }]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 1);
  assert.equal(context.deviceCurrentTask.status, "error");
  assert.match(context.deviceCurrentTask.finalAnswer, /check the device before retrying/i);
  assert.equal(applied.length, 1);
});

test("temporary task-status network failures retry without starting another action", async () => {
  const done = {
    taskId: "task-ui-1",
    status: "done",
    finalAnswer: "Task completed.",
    log: [{ type: "final", content: "Task completed." }],
  };
  const { context, requests, applied, notices } = createPollContext([
    new Error("temporary network failure"),
    { snapshot: done },
  ]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 2);
  assert.equal(applied.length, 1);
  assert.equal(context.deviceCurrentTask.status, "done");
  assert.match(notices[0][0], /reconnect automatically/i);
});

