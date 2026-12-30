/**
 * Autonomous Multi-Step Goal Planner (Auto-DAG) for Sia AI
 * Decomposes compound instructions into a Directed Acyclic Graph (DAG)
 * and executes each sub-task through real verified engines (never faking completion).
 */

const { tryFastDispatch } = require("./fastDispatcher");
const { splitCompoundClauses, startsQuestion } = require("./taskClauses");
const { getChatError } = require("./chatErrors");
const { actionResultSucceeded } = require("./deviceControl/resultStatus");
const { parseWhatsAppMessageRequest } = require("./whatsappIntent");
const { getTaskPlaybook } = require("./memory/brainStore");
const { playbookMessage } = require("./memory/taskPlaybook");

// Exact two-operand integer requests can be answered without model quota.
function simpleArithmetic(text) {
  const match = text.trim().match(/^(?:tell me\s+)?(?:(?:calculate|what(?:'s| is)?)\s+)?(-?\d{1,8})\s*(plus|minus|times|multiplied by|divided by|[+*/×÷-])\s*(-?\d{1,8})(?:\s+equals)?[.?!]*$/i);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[3]);
  let result;
  switch (match[2].toLowerCase()) {
    case "+": case "plus": result = a + b; break;
    case "-": case "minus": result = a - b; break;
    case "*": case "×": case "times": case "multiplied by": result = a * b; break;
    default:
      if (b === 0) return "Division by zero is undefined.";
      result = a / b;
  }
  return Math.abs(result) <= Number.MAX_SAFE_INTEGER ? String(result) : null;
}

class GoalPlanner {
  constructor({ tryFastDispatchImpl = tryFastDispatch, routeImpl = (opts) => require("./router").route(opts) } = {}) {
    this.tryFastDispatch = tryFastDispatchImpl;
    this.route = routeImpl;
    this.pendingPlans = new Map();
  }

  isCompoundGoal(text) {
    if (!text || typeof text !== "string" || parseWhatsAppMessageRequest(text).recognized) return false;
    return splitCompoundClauses(text).length > 1;
  }

  decompose(text) {
    const rawSegments = splitCompoundClauses(text);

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

  async executeFrom(dag, { onStepUpdate = null, sessionId = "default", ownerId = null, chatScope = null } = {}, state) {
    const deviceAgent = require("./deviceControl/agentLoop");
    let awaitingConfirmation = null;

    for (let index = state.nextIndex; index < dag.steps.length; index += 1) {
      // Never run a dependent device operation after a failed prerequisite.
      if (!state.allSuccess) break;
      const step = dag.steps[index];
      step.status = "running";
      step.timestamp = Date.now();
      if (onStepUpdate) onStepUpdate(step);

      try {
        // 1. Check the deterministic dispatcher before starting model planning.
        const fastResult = await this.tryFastDispatch(step.command, {
          sessionId, ownerId, browserPlan: state.browserPlan ??= {},
        });
        if (fastResult.matched) {
          const stepOk = fastResult.ok !== false && actionResultSucceeded(fastResult.steps);
          step.status = stepOk ? "completed" : "failed";
          if (!stepOk) state.allSuccess = false;
          step.result = { answer: fastResult.answer, steps: fastResult.steps, ok: stepOk };
          for (const s of (fastResult.steps || [])) {
            state.executedNodes.push(s);
          }
          if (onStepUpdate) onStepUpdate(step);
          continue;
        }

        // A question doesn't require a device action. Keep private device
        // output out of the model request for this independent follow-up.
        if (startsQuestion.test(step.command) &&
            !/\b(?:clipboard|my screen|my computer|open windows|running apps|whatsapp|my files)\b/i.test(step.command)) {
          let answer = simpleArithmetic(step.command);
          try {
            if (answer === null) {
              const history = [playbookMessage(getTaskPlaybook(chatScope || sessionId))];
              const reply = await this.route({ message: step.command, history, sessionId, ownerId });
              answer = reply?.answer?.trim();
              if (!answer) throw new Error("Empty answer");
            }
          } catch (error) {
            answer = getChatError(error).message;
            state.allSuccess = false;
          }
          step.status = state.allSuccess ? "completed" : "failed";
          step.result = { answer, ok: state.allSuccess };
          state.executedNodes.push({ action: "answer_question", params: {}, result: step.result });
          if (onStepUpdate) onStepUpdate(step);
          continue;
        }

        const snapshot = await deviceAgent.startTask({
          sessionId,
          chatScope,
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
          this.pendingPlans.set(snapshot.taskId, { dag, opts: { onStepUpdate, sessionId, ownerId, chatScope }, state, index, createdAt: Date.now() });
          if (onStepUpdate) onStepUpdate(step);
          break;
        }

        const agentOk = snapshot.status === "done" && actionResultSucceeded(snapshot.log);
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
    if (taskResult?.status === "awaiting_confirmation" && taskResult.pendingConfirmation) {
      pending.createdAt = Date.now();
      return this.report(pending.dag, pending.state, { taskId, pendingConfirmation: taskResult.pendingConfirmation });
    }
    this.pendingPlans.delete(taskId);

    const { dag, opts, state, index } = pending;
    const step = dag.steps[index];
    const success = taskResult?.status === "done" && actionResultSucceeded(taskResult.log);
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
    const progress = awaitingConfirmation
      ? `Waiting for your approval to ${awaitingConfirmation.pendingConfirmation.action.replace(/_/g, " ")} before continuing. ${completedCount} of ${dag.totalSteps} sub-tasks are complete.`
      : state.allSuccess
        ? `Completed ${completedCount} of ${dag.totalSteps} steps.`
        : `Completed ${completedCount}/${dag.totalSteps} steps (${failedCount} failed${notRunCount ? `, ${notRunCount} not run` : ""}).`;

    const answers = dag.steps.filter((step) => step.status === "completed" || step.status === "failed")
      .map((step) => step.id + ". " + (step.result.answer || step.result.error));
    const summary = [...answers, progress].join("\n\n");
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
