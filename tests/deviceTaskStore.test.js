const test = require("node:test");
const assert = require("node:assert/strict");
const taskStore = require("../server/deviceControl/taskStore");

test("new device tasks prune expired terminal records but keep active work", () => {
  const staleCompleted = taskStore.createTask("task-store-expiry-test", "completed task");
  staleCompleted.status = "done";
  staleCompleted.createdAt = Date.now() - 60 * 60 * 1000 - 1;

  const active = taskStore.createTask("task-store-expiry-test", "still running task");
  active.createdAt = Date.now() - 60 * 60 * 1000 - 1;

  taskStore.createTask("task-store-expiry-test", "new task");

  assert.equal(taskStore.getTask(staleCompleted.id, "task-store-expiry-test"), null);
  assert.equal(taskStore.getTask(active.id, "task-store-expiry-test"), active);
});

test("task pruning removes expired records when no new task is created", () => {
  const staleFailed = taskStore.createTask("task-store-sweep-test", "failed task");
  staleFailed.status = "error";
  staleFailed.createdAt = Date.now() - 60 * 60 * 1000 - 1;

  taskStore.pruneOldTasks();

  assert.equal(taskStore.getTask(staleFailed.id, "task-store-sweep-test"), null);
});
