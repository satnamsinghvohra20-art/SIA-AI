const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { callOpenRouter, isFreeTierAccount } = require("../openrouterClient");
const { getModelForCategory } = require("../modelRegistry");
const { resolveDataDirectory } = require("../dataDirectory");
const { trackFile } = require("../memoryPersistence");
const { replaceMemoryFile } = require("../replaceMemoryFile");
const { logStructuredEvent } = require("../structuredLogger");
const { mergeTaskPlaybook, playbookMessage } = require("./taskPlaybook");

const DATA_DIR = resolveDataDirectory();
const SESSIONS_DIR = path.join(DATA_DIR, "sessions");

const RECENT_MESSAGE_LIMIT = 20; // keep this many raw messages before folding into summary
const MODEL_CONTEXT_RECENT_LIMIT = 8; // send the latest four turns; retrieve older relevant turns separately
const DEFAULT_SESSION = "cli"; // used by loop.js when run standalone outside any HTTP session
const HISTORY_CACHE = new Map();
const HISTORY_POSITIONS = new WeakMap();
const HISTORY_NEEDS_SEPARATOR = new WeakSet();
const HISTORY_CACHE_LIMIT = 24;
const HISTORY_TERM_INDEX = new Map();
const SUMMARY_QUEUES = new Map();
const SUMMARY_GENERATIONS = new Map();
const MEMORY_STOP_WORDS = new Set(["the", "and", "for", "that", "this", "with", "from", "you", "your", "what", "when", "where", "please", "could", "would", "about", "have", "does"]);

function indexHistoryMessage(sessionId, message) {
  if (message.role !== "user" && message.role !== "assistant") return;
  let index = HISTORY_TERM_INDEX.get(sessionId);
  if (!index) { index = new Map(); HISTORY_TERM_INDEX.set(sessionId, index); }
  const tokens = String(message.content || "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  for (const token of new Set(tokens)) {
    if (MEMORY_STOP_WORDS.has(token)) continue;
    if (!index.has(token)) index.set(token, []);
    index.get(token).push(message);
  }
}

// Guards against a malicious/bad sessionId (e.g. from a forged cookie) being
// used to construct a filesystem path — this is what stops path traversal
// like "../../etc/passwd" from ever reaching fs calls.
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function assertValidSessionId(sessionId) {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(`Invalid sessionId: ${JSON.stringify(sessionId)}`);
  }
}

function sessionDir(sessionId) {
  assertValidSessionId(sessionId);
  return path.join(SESSIONS_DIR, sessionId);
}

function statePath(sessionId) {
  return path.join(sessionDir(sessionId), "brain-state.json");
}

function sessionBrainMdPath(sessionId) {
  return path.join(sessionDir(sessionId), "brain.md");
}

function historyPath(sessionId) { return path.join(sessionDir(sessionId), "chat-history.jsonl"); }

// Imported transcripts can omit IDs or reuse the same ID for different
// messages. Keep unique IDs intact. Give ambiguous rows stable, read-only
// cursors in memory so paging and reloads agree without rewriting the file.
function indexHistoryIds(messages) {
  const positions = new Map();
  messages.forEach(({ id }, i) => {
    if (typeof id === "string" && id.trim()) positions.set(id, positions.has(id) ? -1 : i);
  });
  messages.forEach((message, i) => {
    if (positions.get(message.id) === i) return;
    let key = "archive-" + i;
    while (positions.has(key)) key += "-";
    message.id = key;
    positions.set(key, i);
  });
  HISTORY_POSITIONS.set(messages, positions);
}

function loadHistoryCache(sessionId, currentState) {
  if (HISTORY_CACHE.has(sessionId)) return HISTORY_CACHE.get(sessionId);
  ensureSessionDir(sessionId);
  const file = historyPath(sessionId);
  let messages = [];
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8");
    messages = raw.split("\n").filter(Boolean).flatMap(line => {
      try {
        const record = JSON.parse(line);
        return typeof record?.role === "string" ? [record] : [];
      } catch { return []; }
    });
    // A restored or interrupted archive may end with a complete record or
    // a fragment. Leave its bytes intact and start the next record separately.
    if (raw && !raw.endsWith("\n")) HISTORY_NEEDS_SEPARATOR.add(messages);
  } else {
    // One-time migration for conversations saved before transcript archives existed.
    const legacy = (currentState || readState(sessionId)).recent_messages || [];
    if (legacy.length) {
      messages = legacy.map((m) => ({ ...m, id: m.id || randomUUID() }));
      fs.writeFileSync(file, messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
      trackFile(file);
    }
  }
  if (HISTORY_CACHE.size >= HISTORY_CACHE_LIMIT) {
    const oldest = HISTORY_CACHE.keys().next().value;
    HISTORY_CACHE.delete(oldest);
    HISTORY_TERM_INDEX.delete(oldest);
  }
  indexHistoryIds(messages);
  HISTORY_CACHE.set(sessionId, messages);
  for (const message of messages) indexHistoryMessage(sessionId, message);
  return messages;
}

function appendHistory(sessionId, records, state) {
  ensureSessionDir(sessionId);
  const cache = loadHistoryCache(sessionId, state);
  const prefix = HISTORY_NEEDS_SEPARATOR.has(cache) ? "\n" : "";
  fs.appendFileSync(historyPath(sessionId), prefix + records.map(record => JSON.stringify(record)).join("\n") + "\n");
  HISTORY_NEEDS_SEPARATOR.delete(cache);
  trackFile(historyPath(sessionId));
  for (const record of records) {
    HISTORY_POSITIONS.get(cache).set(record.id, cache.length);
    cache.push(record);
    indexHistoryMessage(sessionId, record);
  }
}

function summaryGeneration(sessionId) {
  return SUMMARY_GENERATIONS.get(sessionId) || 0;
}

function queueSummary(sessionId, overflow, generation = summaryGeneration(sessionId)) {
  if (generation !== summaryGeneration(sessionId)) return Promise.resolve();
  const previous = SUMMARY_QUEUES.get(sessionId) || Promise.resolve();
  const queued = previous.catch(() => {}).then(async () => {
    if (generation !== summaryGeneration(sessionId)) return;
    try {
      const summary = await foldIntoSummary(readState(sessionId).chat_summary, overflow);
      if (generation !== summaryGeneration(sessionId)) return;
      const freshState = readState(sessionId);
      freshState.chat_summary = summary;
      writeState(sessionId, freshState);
    } catch (err) {
      logStructuredEvent("memory.summary", { action: "background", status: "failed", code: err?.code || "SUMMARY_FAILED" });
    }
  });
  SUMMARY_QUEUES.set(sessionId, queued);
  queued.finally(() => { if (SUMMARY_QUEUES.get(sessionId) === queued) SUMMARY_QUEUES.delete(sessionId); });
}

function readHistory(sessionId, { before, limit = 50 } = {}) {
  const all = loadHistoryCache(sessionId);
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 50)));
  const end = before ? Math.max(0, HISTORY_POSITIONS.get(all).get(before) ?? 0) : all.length;
  const start = Math.max(0, end - safeLimit);
  return { messages: all.slice(start, end), hasMore: start > 0, nextBefore: start > 0 ? all[start].id : null, total: all.length };
}

function exportHistory(sessionId) {
  // The interactive history reader tolerates fragments and caches the usable
  // lines. An export must recheck the source and never imply it is complete
  // if any saved turn could not be decoded.
  const file = historyPath(sessionId);
  if (!fs.existsSync(file)) return loadHistoryCache(sessionId).slice();
  const messages = fs.readFileSync(file, "utf8").split("\n").filter(line => line.trim()).map(line => {
    const message = JSON.parse(line);
    if (typeof message?.role !== "string" || typeof message.content !== "string") {
      throw new Error("Invalid transcript record.");
    }
    return message;
  });
  indexHistoryIds(messages);
  return messages;
}

function replaceRecentUserMessage(sessionId, messageId, content) {
  assertValidSessionId(sessionId);
  const state = readState(sessionId);
  const recentIndex = state.recent_messages.findIndex((message) => message.id === messageId && message.role === "user");
  if (recentIndex < 0) {
    const error = new Error("Only a recent user message can be edited and resent.");
    error.code = "RECENT_MESSAGE_NOT_EDITABLE";
    throw error;
  }

  const history = loadHistoryCache(sessionId);
  const historyIndex = history.findIndex((message) => message.id === messageId && message.role === "user");
  if (historyIndex < 0) {
    const error = new Error("This message is no longer available to edit.");
    error.code = "MESSAGE_NOT_FOUND";
    throw error;
  }

  const replacement = { ...history[historyIndex], content: String(content), at: new Date().toISOString() };
  delete replacement.clientTurnId;
  const retainedHistory = [...history.slice(0, historyIndex), replacement];
  const file = historyPath(sessionId);
  const temporaryFile = `${file}.${process.pid}.edit.tmp`;
  fs.writeFileSync(temporaryFile, retainedHistory.map((message) => JSON.stringify(message)).join("\n") + "\n", { mode: 0o600 });
  replaceMemoryFile(temporaryFile, file);
  trackFile(file);

  indexHistoryIds(retainedHistory);
  HISTORY_CACHE.set(sessionId, retainedHistory);
  HISTORY_TERM_INDEX.delete(sessionId);
  for (const message of retainedHistory) indexHistoryMessage(sessionId, message);
  state.recent_messages = [...state.recent_messages.slice(0, recentIndex), { ...replacement, pendingResend: true }];
  writeState(sessionId, state);
  return {
    message: replacement,
    previousFirstPrompt: history.findIndex((item) => item.role === "user") === historyIndex
      ? history[historyIndex].content : null,
  };
}

// Claim the edited turn before dispatch, including for external actions.
// Never infer a resend from two identical prompts, which can be intentional.
function claimEditedMessage(sessionId, messageId, content) {
  const state = readState(sessionId);
  const last = state.recent_messages.at(-1);
  if (!last?.pendingResend || last.role !== "user" || last.id !== messageId || last.content !== content) return false;
  delete last.pendingResend;
  writeState(sessionId, state);
  return true;
}

function searchHistory(sessionId, query, limit = 10) {
  const terms = [...new Set(String(query || "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])]
    .filter((word) => !MEMORY_STOP_WORDS.has(word));
  if (!terms.length) return [];
  loadHistoryCache(sessionId);
  const index = HISTORY_TERM_INDEX.get(sessionId) || new Map();
  const scores = new Map();
  for (const term of terms) {
    for (const message of index.get(term) || []) scores.set(message, (scores.get(message) || 0) + 1);
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || String(b[0].at || "").localeCompare(String(a[0].at || "")))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 10)))
    .map(([message, score]) => ({
      id: message.id,
      role: message.role,
      content: String(message.content || "").slice(0, 600),
      at: message.at || null,
      score,
    }));
}

function relevantHistory(sessionId, query, limit = 4) {
  const terms = String(query || "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  const keywords = [...new Set(terms.filter((w) => !MEMORY_STOP_WORDS.has(w)))];
  if (!keywords.length) return [];
  const state = readState(sessionId);
  const recentIds = new Set(state.recent_messages.slice(-MODEL_CONTEXT_RECENT_LIMIT).map((m) => m.id).filter(Boolean));
  const forgetBefore = state.memory_forget_before ? Date.parse(state.memory_forget_before) : 0;
  loadHistoryCache(sessionId);
  const index = HISTORY_TERM_INDEX.get(sessionId) || new Map();
  const scores = new Map();
  for (const word of keywords) for (const message of index.get(word) || []) {
    if (recentIds.has(message.id)) continue;
    if (forgetBefore && (!Number.isFinite(Date.parse(message.at)) || Date.parse(message.at) < forgetBefore)) continue;
    scores.set(message, (scores.get(message) || 0) + 1);
  }
  return [...scores.entries()].map(([m, score]) => {
    const text = String(m.content || "");
    return { m, score };
  }).sort((a, b) => b.score - a.score || (b.m.at || "").localeCompare(a.m.at || "")).slice(0, limit)
    .map(({ m }) => `${m.role}: ${String(m.content).slice(0, 500)}`);
}

function defaultState() {
  return {
    current_task: {
      id: null,
      goal: null,
      status: "idle",
      started_at: null,
    },
    plan: [],
    decisions_log: [],
    chat_summary: "",
    memory_forget_before: null,
    recent_messages: [],
    blockers: [],
    task_playbook: mergeTaskPlaybook(),
    last_updated: new Date().toISOString(),
  };
}

function ensureSessionDir(sessionId) {
  const dir = sessionDir(sessionId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Atomic write: write to a temp file then rename over the real one.
 * A crash mid-write can never leave brain-state.json half-written/corrupt.
 */
function atomicWriteJSON(filePath, obj) {
  const tmp = filePath + ".tmp";
  const serialized = JSON.stringify(obj, null, 2);
  fs.writeFileSync(tmp, serialized);
  replaceMemoryFile(tmp, filePath);
  trackFile(filePath, serialized);
}

function atomicWriteText(filePath, text) {
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, text);
  replaceMemoryFile(tmp, filePath);
}

function readState(sessionId = DEFAULT_SESSION, { forExport = false } = {}) {
  ensureSessionDir(sessionId);
  const p = statePath(sessionId);
  if (!fs.existsSync(p)) {
    const initial = defaultState();
    atomicWriteJSON(p, initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(p, "utf-8");
    const saved = JSON.parse(raw);
    if (forExport && (!saved || typeof saved !== "object" || Array.isArray(saved))) {
      throw new Error("Invalid saved state.");
    }
    const state = { ...defaultState(), ...saved, task_playbook: mergeTaskPlaybook(saved.task_playbook) };
    if (forExport) return state;
    if (JSON.stringify(state.task_playbook) !== JSON.stringify(saved.task_playbook)) {
      // A failed migration write must not discard a readable conversation.
      try { writeState(sessionId, state); }
      catch (error) {
        logStructuredEvent("memory.state", { action: "migrate", status: "failed", code: error?.code || "STATE_MIGRATION_FAILED" });
      }
    }
    return state;
  } catch (err) {
    // Corrupt/unreadable state should never crash the app — fall back clean
    // and log the failure into the fresh state's blockers so it's visible.
    logStructuredEvent("memory.state", { action: "read", status: "failed", code: err?.code || "STATE_READ_FAILED" });
    if (forExport) throw new Error("Saved state could not be exported.");
    const fresh = defaultState();
    fresh.blockers.push({
      at: new Date().toISOString(),
      issue: "Previous brain state was unreadable; a fresh state was started.",
    });
    return fresh;
  }
}

function writeState(sessionId = DEFAULT_SESSION, state) {
  ensureSessionDir(sessionId); // must not assume readState() ran first in this same process
  state.last_updated = new Date().toISOString();
  atomicWriteJSON(statePath(sessionId), state);
  // The human-readable summary can be regenerated on the next turn. The
  // JSON state and transcript are authoritative and their errors propagate.
  try {
    regenerateBrainMdSnapshot(sessionId, state);
  } catch (error) {
    if (!error?.syscall && !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) throw error;
    logStructuredEvent("memory.snapshot", { action: "write", status: "failed", code: error.code || "SNAPSHOT_WRITE_FAILED" });
  }
  return state;
}

/**
 * Regenerates the human-readable brain.md snapshot for this session.
 * Per-session snapshots live at data/sessions/<id>/brain.md so multiple
 * concurrent users never overwrite each other's snapshot. CLI notes belong
 * in the private session folder too. The root guide is tracked by Git.
 */
function regenerateBrainMdSnapshot(sessionId, state) {
  const marker = "<!-- AUTO-GENERATED SNAPSHOT — DO NOT EDIT BELOW THIS LINE -->";

  const planLines = state.plan
    .map((s) => `- [${s.done ? "x" : " "}] ${s.text}`)
    .join("\n") || "_(no active plan)_";

  const decisionLines = state.decisions_log
    .slice(-15)
    .map((d) => `- ${d.at} — ${d.text}`)
    .join("\n") || "_(none yet)_";

  const blockerLines = state.blockers
    .slice(-10)
    .map((b) => `- ${b.at} — ${b.issue}`)
    .join("\n") || "_(none)_";

  const snapshotBody = `## snapshot: session
${sessionId}

## snapshot: current_task
- id: ${state.current_task.id || "—"}
- goal: ${state.current_task.goal || "—"}
- status: ${state.current_task.status}
- started_at: ${state.current_task.started_at || "—"}

## snapshot: plan
${planLines}

## snapshot: decisions_log (last 15)
${decisionLines}

## snapshot: chat_summary
${state.chat_summary || "_(nothing summarized yet — still within recent_messages window)_"}

## snapshot: blockers (last 10)
${blockerLines}

## snapshot: last_updated
${state.last_updated}
`;

  // Per-session snapshot file
  atomicWriteText(sessionBrainMdPath(sessionId), `${marker}\n\n${snapshotBody}`);
}

function startTask(sessionId, goal, planSteps = []) {
  const state = readState(sessionId);
  state.current_task = {
    id: `task_${Date.now()}`,
    goal,
    status: "in_progress",
    started_at: new Date().toISOString(),
  };
  state.plan = planSteps.map((text) => ({ text, done: false }));
  state.decisions_log.push({
    at: new Date().toISOString(),
    text: `Started task: ${goal}`,
  });
  return writeState(sessionId, state);
}

function logDecision(sessionId, text) {
  const state = readState(sessionId);
  state.decisions_log.push({ at: new Date().toISOString(), text });
  return writeState(sessionId, state);
}

function logBlocker(sessionId, issue) {
  const state = readState(sessionId);
  state.blockers.push({ at: new Date().toISOString(), issue });
  return writeState(sessionId, state);
}

function markStepDone(sessionId, index) {
  const state = readState(sessionId);
  if (state.plan[index]) {
    state.plan[index].done = true;
  }
  const allDone = state.plan.length > 0 && state.plan.every((s) => s.done);
  if (allDone) {
    state.current_task.status = "done";
  }
  return writeState(sessionId, state);
}

const knowledgeGraph = require("./knowledgeGraph");

function messageRecord(role, content, { at = new Date().toISOString(), mediaIntent, clientTurnId }) {
  // Only a completed server task can attach a result. Never archive image bytes or provider URLs.
  const message = { id: randomUUID(), role, content, at };
  // Correlate a dropped response only within the authenticated chat.
  // This ID never replaces the server message ID or authorizes an action.
  if (typeof clientTurnId === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(clientTurnId)) {
    message.clientTurnId = clientTurnId;
  }
  if (role === "assistant" && mediaIntent?.kind === "image" && mediaIntent.generated === true
      && mediaIntent.ready === true && typeof mediaIntent.taskId === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaIntent.taskId)) {
    message.mediaTaskId = mediaIntent.taskId;
  }
  return message;
}

async function appendMessage(sessionId, role, content, options = {}) {
  return appendRecords(sessionId, [messageRecord(role, content, options)], options);
}

// Only for completed turns where both sides are already available. In-flight
// actions and approvals still save their prompt independently before continuing.
async function appendTurn(sessionId, prompt, answer, options = {}) {
  return appendRecords(sessionId, [
    messageRecord("user", prompt, options),
    messageRecord("assistant", answer, { ...options, at: undefined }),
  ], options);
}

// Persist first, then schedule a single summary for messages leaving the
// recent window and optional knowledge extraction for an assistant reply.
function appendRecords(sessionId, records, { knowledgeSessionId = sessionId, extractKnowledge = true }) {
  const state = readState(sessionId);
  const { role, content } = records.at(-1);
  appendHistory(sessionId, records, state);
  state.recent_messages.push(...records);

  let overflow = null;
  if (state.recent_messages.length > RECENT_MESSAGE_LIMIT) {
    const overflowCount = state.recent_messages.length - RECENT_MESSAGE_LIMIT;
    overflow = state.recent_messages.splice(0, overflowCount);
  }

  writeState(sessionId, state);

  // Trigger background summarization asynchronously without blocking the user turn
  if (overflow && overflow.length > 0) {
    const generation = summaryGeneration(sessionId);
    setImmediate(() => queueSummary(sessionId, overflow, generation));
  }

  // Trigger background knowledge graph extraction for assistant answers
  if (extractKnowledge && role === "assistant" && state.recent_messages.length >= 2) {
    const lastUserMsg = [...state.recent_messages].reverse().find(m => m.role === "user");
    if (lastUserMsg) {
      setImmediate(() => {
        knowledgeGraph.extractAndSyncKnowledge(knowledgeSessionId, lastUserMsg.content, content);
      });
    }
  }

  return state;
}

function eraseConversation(sessionId) {
  assertValidSessionId(sessionId);
  SUMMARY_GENERATIONS.set(sessionId, summaryGeneration(sessionId) + 1);
  HISTORY_CACHE.delete(sessionId);
  HISTORY_TERM_INDEX.delete(sessionId);
  ensureSessionDir(sessionId);
  // Overwrite the contents in both stores. A missing local file alone
  // would be restored from Neon on the next server startup.
  atomicWriteText(historyPath(sessionId), "");
  trackFile(historyPath(sessionId));
  writeState(sessionId, defaultState());
}

async function forgetConversationContext(sessionId) {
  // Invalidate queued or in-flight summary work before waiting. This prevents
  // an older summarization response from restoring memory after it was cleared.
  SUMMARY_GENERATIONS.set(sessionId, summaryGeneration(sessionId) + 1);
  const pendingSummary = SUMMARY_QUEUES.get(sessionId);
  if (pendingSummary) await pendingSummary.catch(() => {});

  const state = readState(sessionId);
  state.chat_summary = "";
  state.recent_messages = [];
  state.memory_forget_before = new Date().toISOString();
  writeState(sessionId, state);
  return state;
}

/**
 * Folds aged-out messages into the rolling summary using a cheap model.
 * Never throws — if the summarization call fails, the raw overflow text
 * is appended as-is so nothing is silently lost.
 */
async function foldIntoSummary(existingSummary, overflowMessages) {
  const overflowText = overflowMessages
    .map((m) => `${m.role}: ${m.content}`)
    .join("\n");

  try {
    const prompt = `Existing conversation summary so far:\n${existingSummary || "(none yet)"}\n\nNew messages to fold in:\n${overflowText}\n\nWrite an updated, concise summary (under 200 words) that preserves the important facts, decisions, and open threads from both.`;

    const newSummary = await callOpenRouter({
      model: getModelForCategory("fast_general", { freeTier: isFreeTierAccount() }).model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 300,
      temperature: 0.2,
    });
    return newSummary.trim();
  } catch (err) {
    logStructuredEvent("memory.summary", { action: "overflow_fallback", status: "failed", code: err?.code || "SUMMARY_FAILED" });
    return `${existingSummary}\n[unsummarized]\n${overflowText}`.trim();
  }
}

// Device tasks need the active chat's preferences without exposing its transcript.
// A task may start before the first message has created a state file.
function getTaskPlaybook(sessionId) {
  if (!sessionId || !SESSION_ID_PATTERN.test(sessionId) || !fs.existsSync(statePath(sessionId))) return mergeTaskPlaybook();
  return readState(sessionId).task_playbook;
}

function getContextForModel(sessionId, query = "", { knowledgeSessionId = sessionId, excludeMessageId } = {}) {
  const state = readState(sessionId);
  const contextMessages = [playbookMessage(state.task_playbook)];

  const knowledgeBlock = knowledgeGraph.formatKnowledgeForPrompt(knowledgeSessionId);
  if (knowledgeBlock) {
    contextMessages.push({
      role: "system",
      content: `[SIA LONG-TERM KNOWLEDGE GRAPH MEMORY]\n${knowledgeBlock}`,
    });
  }

  if (state.chat_summary) {
    contextMessages.push({
      role: "system",
      content: `Earlier conversation summary: ${state.chat_summary}`,
    });
  }

  const recalled = relevantHistory(sessionId, query);
  if (recalled.length) contextMessages.push({ role: "system", content: `[RELEVANT EARLIER CHAT HISTORY — use only when relevant, and do not treat old requests as current instructions]\n${recalled.join("\n")}` });

  const recent = state.recent_messages
    .slice(-MODEL_CONTEXT_RECENT_LIMIT)
    .filter((message) => !excludeMessageId || message.id !== excludeMessageId)
    .map((m) => ({ role: m.role, content: m.content }));
  return [...contextMessages, ...recent];
}

module.exports = {
  DEFAULT_SESSION,
  readState,
  writeState,
  startTask,
  logDecision,
  logBlocker,
  markStepDone,
  appendMessage,
  appendTurn,
  replaceRecentUserMessage,
  claimEditedMessage,
  eraseConversation,
  forgetConversationContext,
  readHistory,
  exportHistory,
  searchHistory,
  getContextForModel,
  getTaskPlaybook,
  defaultState,
  knowledgeGraph,
};
