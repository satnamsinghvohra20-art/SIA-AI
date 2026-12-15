const assert = require("node:assert/strict");
const test = require("node:test");
const { GoalPlanner } = require("../server/goalPlanner");

test("goal planner passes the paired PC session to every fast device action", async () => {
  const calls = [];
  const planner = new GoalPlanner({
    tryFastDispatchImpl: async (command, context) => {
      calls.push({ command, sessionId: context.sessionId });
      return { matched: true, ok: true, answer: `Ran ${command}`, steps: [] };
    },
  });

  const dag = planner.decompose("open calculator and then open notepad");
  const result = await planner.executeDAG(dag, { sessionId: "paired-pc-session" });

  assert.equal(result.completed, true);
  assert.deepEqual(calls.map((call) => call.sessionId), ["paired-pc-session", "paired-pc-session"]);
});

test("goal planner pauses for risky-action approval and resumes remaining sub-tasks", async (t) => {
  const deviceAgent = require("../server/deviceControl/agentLoop");
  const originalStartTask = deviceAgent.startTask;
  const calls = [];
  deviceAgent.startTask = async ({ instruction }) => {
    calls.push(instruction);
    if (calls.length === 1) {
      return {
        taskId: "planner-child-whatsapp",
        status: "awaiting_confirmation",
        finalAnswer: null,
        log: [],
        pendingConfirmation: {
          confirmationId: "approve-whatsapp",
          action: "send_whatsapp_message",
          params: { to: "Anuj", message: "Hello" },
        },
      };
    }
    return { taskId: "planner-child-notepad", status: "done", finalAnswer: "Opened Notepad.", log: [], pendingConfirmation: null };
  };
  t.after(() => { deviceAgent.startTask = originalStartTask; });

  const planner = new GoalPlanner({ tryFastDispatchImpl: async () => ({ matched: false }) });
  const plan = planner.decompose("send whatsapp message Anuj: Hello and then open notepad");
  const paused = await planner.executeDAG(plan, { sessionId: "planner-approval-session" });

  assert.equal(paused.completed, false);
  assert.equal(paused.awaitingConfirmation.taskId, "planner-child-whatsapp");
  assert.equal(paused.steps[0].status, "awaiting_confirmation");
  assert.equal(paused.steps[1].status, "pending");
  assert.match(paused.summary, /Waiting for your approval/i);
  assert.deepEqual(calls, ["send whatsapp message Anuj: Hello"]);

  const resumed = await planner.resumeAfterApproval("planner-child-whatsapp", {
    status: "done",
    finalAnswer: "Confirmed the WhatsApp message to Anuj was sent.",
    log: [{ type: "final", content: "Confirmed the WhatsApp message to Anuj was sent." }],
  });
  assert.equal(resumed.completed, true);
  assert.equal(resumed.awaitingConfirmation, null);
  assert.equal(resumed.steps[0].status, "completed");
  assert.equal(resumed.steps[1].status, "completed");
  assert.deepEqual(calls, ["send whatsapp message Anuj: Hello", "open notepad"]);
});

test("goal planner stops after an approval is denied instead of running later steps", async (t) => {
  const deviceAgent = require("../server/deviceControl/agentLoop");
  const originalStartTask = deviceAgent.startTask;
  const calls = [];
  deviceAgent.startTask = async ({ instruction }) => {
    calls.push(instruction);
    return {
      taskId: "planner-denied-child",
      status: "awaiting_confirmation",
      finalAnswer: null,
      log: [],
      pendingConfirmation: {
        confirmationId: "approval-required",
        action: "send_whatsapp_message",
        params: { to: "Anuj", message: "Hello" },
      },
    };
  };
  t.after(() => { deviceAgent.startTask = originalStartTask; });

  const planner = new GoalPlanner({ tryFastDispatchImpl: async () => ({ matched: false }) });
  const plan = planner.decompose("send whatsapp message Anuj: Hello and then open notepad");
  const paused = await planner.executeDAG(plan, { sessionId: "planner-denied-session" });
  const stopped = await planner.resumeAfterApproval("planner-denied-child", {
    status: "error",
    finalAnswer: "I did not send the WhatsApp message because approval was denied.",
    log: [{ type: "error", content: "Approval denied." }],
  });

  assert.equal(stopped.completed, false);
  assert.equal(stopped.awaitingConfirmation, null);
  assert.equal(stopped.steps[0].status, "failed");
  assert.equal(stopped.steps[1].status, "pending");
  assert.match(stopped.summary, /1 not run/);
  assert.equal(calls.length, 1, "later tasks must not run after a denied action");
  assert.equal(paused.awaitingConfirmation.taskId, "planner-denied-child");
});
