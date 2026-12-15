/**
 * Autonomous Multi-Step Goal Planner (Auto-DAG) for Sia AI
 * Decomposes compound instructions into a Directed Acyclic Graph (DAG)
 * and executes each sub-task through real verified engines (never faking completion).
 */

const { tryFastDispatch } = require("./fastDispatcher");

class GoalPlanner {
  constructor({ tryFastDispatchImpl = tryFastDispatch } = {}) {
    this.tryFastDispatch = tryFastDispatchImpl;
    this.pendingPlans = new Map();
    this.compoundSplitters = [
      /\s+(?:and\s+then|then\s+also|then|after\s+that|and\s+also|and)\s+/i,
      /\s*;\s*/,
      /\s*,\s*(?:then|and\s+then|and)\s+/i,
    ];
  }

  isCompoundGoal(text) {
    if (!text || typeof text !== "string") return false;
    const t = text.trim();
    if (t.length < 10) return false;

    const hasConnector = this.compoundSplitters.some((regex) => regex.test(t));
    if (!hasConnector) return false;

    const actionVerbs = [
      "open", "launch", "play", "search", "order", "buy", "send", "message",
      "volume", "mute", "calculate", "write", "read", "screenshot", "find",
      "close", "lock", "minimize", "maximize", "run", "execute", "call",
    ];

    const regex = new RegExp(`\\b(?:${actionVerbs.join("|")})\\b`, "gi");
    const matches = t.match(regex);
    return Boolean(matches && matches.length >= 2);
  }

  decompose(text) {
    const rawSegments = text
      .split(/\s+(?:and\s+then|then\s+also|then|after\s+that|and\s+also|and)\s+|\s*;\s*|\s*,\s*(?:then|and\s+then|and)\s+/i)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const steps = rawSegments.map((segment, index) => ({
      id: index + 1,
      title: segment.charAt(0).toUpperCase() + segment.slice(1),
      command: segment,
      status: "pending", // pending | running | awaiting_confirmation | completed | failed
      result: null,
      timestamp: null,
    }));

    return {
      id: `dag_${Date.now()}`,
      goal: text,
      totalSteps: steps.length,
      steps,
    };
  }

  async decomposeIntoDAG(text) {
    return this.decompose(text);
  }

  async executeDAG(dag, opts = {}) {
    this.prunePendingPlans();
    const state = { nextIndex: 0, executedNodes: [], allSuccess: true };
    return this.executeFrom(dag, opts, state);
  }

  prunePendingPlans(maxAgeMs = 60 * 60 * 1000) {
    const cutoff = Date.now() - maxAgeMs;
    for (const [taskId, pending] of this.pendingPlans) {
      if (pending.createdAt < cutoff) this.pendingPlans.delete(taskId);
    }
  }

  async executeFrom(dag, { onStepUpdate = null, sessionId = "default", ownerId = null } = {}, state) {
    const deviceAgent = require("./deviceControl/agentLoop");
    let awaitingConfirmation = null;

    for (let index = state.nextIndex; index < dag.steps.length; index += 1) {
      const step = dag.steps[index];
      step.status = "running";
      step.timestamp = Date.now();
      if (onStepUpdate) onStepUpdate(step);

      try {
        // 1. Check the deterministic dispatcher before starting model planning.
        const fastResult = await this.tryFastDispatch(step.command, { sessionId, ownerId });
        if (fastResult.matched) {
          const stepOk = fastResult.ok !== false;
          step.status = stepOk ? "completed" : "failed";
          if (!stepOk) state.allSuccess = false;
          step.result = { answer: fastResult.answer, steps: fastResult.steps, ok: stepOk };
          for (const s of (fastResult.steps || [])) {
            state.executedNodes.push(s);
          }
          if (onStepUpdate) onStepUpdate(step);
          continue;
        }

        // 2. Execute genuinely via the Device Agent Loop (never fake-complete)
        const snapshot = await deviceAgent.startTask({
          sessionId,
          ownerId,
          instruction: step.command,
        });

        if (snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation) {
          step.status = "awaiting_confirmation";
          step.result = {
            answer: `Waiting for your approval to ${snapshot.pendingConfirmation.action.replace(/_/g, " ")}.`,
            steps: snapshot.log,
            ok: false,
            awaitingConfirmation: true,
          };
          state.executedNodes.push({
            action: "device_agent",
            params: { command: step.command },
            result: { ok: false, answer: step.result.answer, awaitingConfirmation: true },
            taskId: snapshot.taskId,
          });
          awaitingConfirmation = { taskId: snapshot.taskId, pendingConfirmation: snapshot.pendingConfirmation };
          this.pendingPlans.set(snapshot.taskId, { dag, opts: { onStepUpdate, sessionId, ownerId }, state, index, createdAt: Date.now() });
          if (onStepUpdate) onStepUpdate(step);
          break;
        }

        const agentOk = snapshot.status === "done";
        step.status = agentOk ? "completed" : "failed";
        if (!agentOk) state.allSuccess = false;
        step.result = {
          answer: snapshot.finalAnswer || (agentOk ? "Completed." : "Failed."),
          steps: snapshot.log,
          ok: agentOk,
        };
        state.executedNodes.push({
          action: "device_agent",
          params: { command: step.command },
          result: { ok: agentOk, answer: step.result.answer },
        });
        if (onStepUpdate) onStepUpdate(step);
      } catch (err) {
        step.status = "failed";
        step.result = { error: err.message, ok: false };
        state.allSuccess = false;
        state.executedNodes.push({
          action: "error",
          params: { command: step.command },
          result: { ok: false, error: err.message },
        });
        if (onStepUpdate) onStepUpdate(step);
      }
    }

    return this.report(dag, state, awaitingConfirmation);
  }

  async resumeAfterApproval(taskId, taskResult) {
    this.prunePendingPlans();
    const pending = this.pendingPlans.get(taskId);
    if (!pending) return null;
    this.pendingPlans.delete(taskId);

    const { dag, opts, state, index } = pending;
    const step = dag.steps[index];
    const success = taskResult?.status === "done";
    step.status = success ? "completed" : "failed";
    step.result = {
      answer: taskResult?.finalAnswer || (success ? "Completed." : "The approved action did not complete."),
      steps: taskResult?.log || [],
      ok: success,
    };
    state.allSuccess = state.allSuccess && success;
    const node = state.executedNodes.findLast((item) => item.taskId === taskId);
    if (node) node.result = { ok: success, answer: step.result.answer };
    if (opts.onStepUpdate) opts.onStepUpdate(step);

    if (!success) return this.report(dag, state);
    state.nextIndex = index + 1;
    return this.executeFrom(dag, opts, state);
  }

  report(dag, state, awaitingConfirmation = null) {
    const completedCount = dag.steps.filter((step) => step.status === "completed").length;
    const failedCount = dag.steps.filter((step) => step.status === "failed").length;
    const notRunCount = dag.steps.filter((step) => step.status === "pending").length;
    const summary = awaitingConfirmation
      ? `Waiting for your approval to ${awaitingConfirmation.pendingConfirmation.action.replace(/_/g, " ")} before continuing. ${completedCount} of ${dag.totalSteps} sub-tasks are complete.`
      : state.allSuccess
        ? `Autonomous Goal Planner executed and verified ${completedCount} of ${dag.totalSteps} sub-tasks successfully.`
        : `Autonomous Goal Planner completed ${completedCount}/${dag.totalSteps} sub-tasks (${failedCount} failed${notRunCount ? `, ${notRunCount} not run` : ""}).`;

    return {
      goal: dag.goal,
      completed: state.allSuccess && !awaitingConfirmation,
      progress: `${completedCount}/${dag.totalSteps} steps completed`,
      steps: dag.steps,
      executedNodes: state.executedNodes,
      summary,
      awaitingConfirmation,
    };
  }

  async executePlan(dag, opts = {}) {
    return this.executeDAG(dag, opts);
  }
}

const goalPlanner = new GoalPlanner();
module.exports = { goalPlanner, GoalPlanner };
