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
  assert.match(result.finalAnswer, /couldn't verify that action/i);
});

test("device agent relays a useful clarification when no tool call is needed", async () => {
  const task = taskStore.createTask("clarification-test", "open my calendar");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Which calendar should I open: Google Calendar or Outlook?", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.equal(result.finalAnswer, "Which calendar should I open: Google Calendar or Outlook?");
  assert.doesNotMatch(result.finalAnswer, /completed successfully|done, sir/i);
});

test("device agent suppresses model claims of success without a confirming tool result", async () => {
  const task = taskStore.createTask("false-success-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir. Calculator is open.", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /couldn't verify/i);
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
