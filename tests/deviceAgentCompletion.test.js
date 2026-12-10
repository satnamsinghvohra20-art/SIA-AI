const test = require("node:test");
const assert = require("node:assert/strict");
const { runOfflineHeuristic, stepLoop } = require("../server/deviceControl/agentLoop");
const taskStore = require("../server/deviceControl/taskStore");

test("offline device fallback reports action failures instead of marking them done", async () => {
  const task = taskStore.createTask("offline-failure-test", "open calculator");
  const handled = await runOfflineHeuristic(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    executeActionImpl: async () => ({ ok: false, error: "The paired PC is disconnected." }),
  });

  assert.equal(handled, true);
  assert.equal(task.status, "error");
  assert.match(task.finalAnswer, /paired PC is disconnected/);
  assert.equal(task.log.at(-1).type, "error");
});

test("offline device fallback pauses risky actions for approval", async () => {
  const task = taskStore.createTask("offline-approval-test", "lock pc");
  const handled = await runOfflineHeuristic(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    executeActionImpl: async () => ({
      ok: false,
      needsConfirmation: true,
      confirmationId: "confirm-lock",
      note: "Locking the PC needs approval.",
    }),
  });

  assert.equal(handled, true);
  assert.equal(task.status, "awaiting_confirmation");
  assert.equal(task.pendingConfirmation.confirmationId, "confirm-lock");
  assert.equal(task.messages[0].tool_calls[0].id, task.pendingConfirmation.toolCallId);
});

test("device agent cannot claim success without a completed action", async () => {
  const task = taskStore.createTask("no-action-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir.", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /did not execute or confirm an action/);
});

test("device agent does not expose provider errors or claim success offline", async () => {
  const task = taskStore.createTask("provider-error-test", "summarize a poem about roses");
  const result = await stepLoop(task, {
    invokeModel: async () => { throw new Error("provider quota details should remain private"); },
  });

  assert.equal(result.status, "error");
  assert.doesNotMatch(result.finalAnswer, /provider quota details/);
  assert.match(result.finalAnswer, /no device action was completed/i);
});
