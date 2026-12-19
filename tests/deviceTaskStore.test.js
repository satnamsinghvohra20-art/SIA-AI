const test = require("node:test");
const assert = require("node:assert/strict");
const taskStore = require("../server/deviceControl/taskStore");

test("an expired approval is unusable even between cleanup sweeps", () => {
  const task = taskStore.createTask("stale-decision", "open test app");
  task.createdAt = Date.now() - 3600001;
  task.status = "awaiting_confirmation";
  task.pendingConfirmation = { confirmationId: "expired" };
  assert.equal(taskStore.getTask(task.id, task.sessionId), null);
});

test("approval recovery follows the current step only within the same session and chat", () => {
  const { createTask, getReviewTask } = taskStore;
  const first = createTask("test-owner", "first");
  const next = createTask("test-owner", "second");
  first.chatScope = next.chatScope = "chat-a";
  first.nextReviewTaskId = next.id;
  assert.equal(getReviewTask(first.id, "test-owner", "chat-a"), next);
  assert.equal(getReviewTask(first.id, "other-owner", "chat-a"), null);
  assert.equal(getReviewTask(first.id, "test-owner", "chat-b"), null);
  next.chatScope = "chat-b";
  assert.equal(getReviewTask(first.id, "test-owner", "chat-a"), null);
  next.chatScope = "chat-a";
  next.parentTaskId = first.id;
  assert.equal(getReviewTask(next.id, "test-owner", "chat-a"), null);
  delete next.parentTaskId;
  next.nextReviewTaskId = first.id;
  assert.equal(getReviewTask(first.id, "test-owner", "chat-a"), null);
});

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
