const { randomUUID } = require("crypto");
const { currentOwnerMemory } = require("../accounts/memoryIdentity");

/**
 * TASK STORE
 * ----------
 * In-memory (per-process) store of device-control agent tasks. A task is
 * a resumable loop: it holds the full tool-calling conversation so a
 * paused-for-confirmation task can pick back up exactly where it left off.
 *
 * In-memory means tasks don't survive a server restart and don't share
 * state across multiple instances — fine for a single-process personal
 * deployment (the same tier this whole project is currently at per
 * FEATURES.md), not for horizontal scaling. If you outgrow that, swap
 * this for a Redis/DB-backed store without changing agentLoop.js's API.
 */

const tasks = new Map();
const TASK_RETENTION_MS = 1000 * 60 * 60;
const TASK_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

function expired(task, cutoff) {
  return task.createdAt < cutoff && task.status !== "running" && !task.reviewInProgress;
}

function pruneOldTasks(maxAgeMs = TASK_RETENTION_MS) {
  const cutoff = Date.now() - maxAgeMs;
  for (const [id, task] of tasks) {
    if (expired(task, cutoff)) tasks.delete(id);
  }
}

// Device tasks retain their tool conversation for progress and approval
// recovery. Expire old completed/approval-waiting records during long-running
// sessions, and sweep before insertion so old task transcripts do not remain
// in memory indefinitely.
const taskSweep = setInterval(pruneOldTasks, TASK_SWEEP_INTERVAL_MS);
taskSweep.unref?.();

function createTask(sessionId, instruction, ownerId = null) {
  pruneOldTasks();
  const id = randomUUID();
  const task = {
    id,
    sessionId,
    ownerId,
    workspace: currentOwnerMemory(),
    instruction,
    status: "running", // running | awaiting_confirmation | done | error
    log: [],
    messages: [],
    pendingConfirmation: null,
    createdAt: Date.now(),
  };
  tasks.set(id, task);
  return task;
}

function getTask(id, sessionId) {
  const task = tasks.get(id);
  if (!task || task.sessionId !== sessionId || task.workspace !== currentOwnerMemory()) return null;
  if (expired(task, Date.now() - TASK_RETENTION_MS)) {
    tasks.delete(id);
    return null;
  }
  return task;
}

// A foreground plan can stop at more than one approval. Follow its saved
// transition only inside the same session and chat, without rerunning a step.
function getReviewTask(id, sessionId, scope) {
  const visited = new Set();
  while (id && scope && !visited.has(id)) {
    visited.add(id);
    const task = getTask(id, sessionId);
    if (!task || task.chatScope !== scope || task.parentTaskId) return null;
    if (!task.nextReviewTaskId) return task;
    id = task.nextReviewTaskId;
  }
  return null;
}

function pendingForChat(sessionId, scope) {
  pruneOldTasks();
  const workspace = currentOwnerMemory();
  return [...tasks.values()]
    .filter(task => scope && !task.parentTaskId && task.workspace === workspace &&
      task.sessionId === sessionId && task.chatScope === scope &&
      task.status === "awaiting_confirmation" && task.pendingConfirmation)
    .map(task => {
      const { confirmationId, action, params, comparison } = task.pendingConfirmation;
      return { taskId: task.id, pendingConfirmation: { confirmationId, action, params, ...(comparison ? { comparison } : {}) } };
    });
}

function forgetChat(sessionId, scope) {
  const removed = [];
  // A verified owner's edit or deletion invalidates approvals in every
  // browser for this chat. Local sessions still have separate histories.
  const workspace = currentOwnerMemory();
  for (const [id, task] of tasks) {
    if (scope && task.chatScope === scope && task.workspace === workspace &&
        (workspace || task.sessionId === sessionId)) {
      tasks.delete(id);
      removed.push(id);
    }
  }
  return removed;
}

module.exports = { createTask, getTask, getReviewTask, pruneOldTasks, pendingForChat, forgetChat };
