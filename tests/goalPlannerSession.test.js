const assert = require("node:assert/strict");
const test = require("node:test");
const { GoalPlanner } = require("../server/goalPlanner");

test("split only actionable requests, keeping queries, messages and purchases intact", () => {
  const planner = new GoalPlanner();
  for (const prompt of [
    "Open Notepad and type please wait and then open the folder",
    "Send WhatsApp message anuj: hello and then open calculator",
    "Compare prices and then add it to my cart",
    "Explain how to unlock and then open my laptop",
    "Don't open settings and then open calculator",
    'Search for "bread and then open the shop"',
    "Open YouTube and play rock and roll",
  ]) assert.equal(planner.isCompoundGoal(prompt), false, prompt);
  assert.equal(planner.isCompoundGoal("Send WhatsApp message anuj hello and then open calculator"), true);
  const plan = planner.decompose("Sia, please show system info, then list running apps and tell me a joke");
  assert.deepEqual(plan.steps.map(s => s.command), ["Sia, please show system info", "list running apps", "tell me a joke"]);
});

test("a device result and a normal question both reach the answer without passing PC data to a model", async () => {
  const planner = new GoalPlanner({
    tryFastDispatchImpl: async command => command.startsWith("Show")
      ? { matched: true, ok: true, answer: "Private device details" } : { matched: false },
    routeImpl: async ({ message, history, sessionId, ownerId }) => {
      assert.equal(message, "tell me how many days are in a leap year");
      assert.equal(history.length, 1);
      assert.equal(history[0].role, "system");
      assert.match(history[0].content, /SIA TASK PLAYBOOK/);
      assert.doesNotMatch(history[0].content, /Private device details/);
      assert.equal(sessionId, "session");
      assert.equal(ownerId, "owner");
      return { answer: "366 days" };
    },
  });
  const dag = planner.decompose("Show system info and then tell me how many days are in a leap year");
  const report = await planner.executeDAG(dag, { sessionId: "session", ownerId: "owner" });
  assert.equal(report.completed, true);
  assert.match(report.summary, /Private device details[\s\S]+366 days/);
});

test("question errors are sanitized, prior results preserved and subsequent actions skipped", async () => {
  const calls = [];
  const planner = new GoalPlanner({
    tryFastDispatchImpl: async command => {
      calls.push(command);
      return command === "open calendar" ? { matched: true, answer: "Calendar opened" } : { matched: false };
    },
    routeImpl: async () => { throw new Error("HTTP 429 sensitive raw provider detail"); },
  });
  const plan = planner.decompose("open calendar then tell me a joke then open calculator");
  const report = await planner.executeDAG(plan);
  assert.deepEqual(calls, ["open calendar", "tell me a joke"]);
  assert.equal(report.completed, false);
  assert.match(report.summary, /Calendar opened[\s\S]+rate-limiting[\s\S]+1 not run/);
  assert.doesNotMatch(report.summary, /sensitive/);
});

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
