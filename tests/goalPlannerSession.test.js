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
