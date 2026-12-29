const fs = require("fs");
const path = require("path");
const { resolveDataDirectory } = require("./dataDirectory");
const { trackFile } = require("./memoryPersistence");
const { replaceMemoryFile } = require("./replaceMemoryFile");
const { randomUUID } = require("crypto");
const { logStructuredEvent } = require("./structuredLogger");

const DATA_DIR = resolveDataDirectory();
const SESSIONS_DIR = path.join(DATA_DIR, "sessions");
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const { parseConversationIndex, CONVERSATION_ID_PATTERN, LEGACY_CONVERSATION_ID } = require("./conversationIndex");

function assertSessionId(sessionId) {
  if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) throw new Error("Invalid SIA session.");
}

function indexPath(sessionId) {
  assertSessionId(sessionId);
  return path.join(SESSIONS_DIR, sessionId, "conversations.json");
}

function readIndex(sessionId) {
  const file = indexPath(sessionId);
  try {
    return parseConversationIndex(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    logStructuredEvent("conversation.storage", { action: "read", status: "failed", code: error?.code || "CONVERSATION_READ_FAILED" });
    throw Object.assign(new Error("SIA could not read the saved chat list. The list was left unchanged."), {
      code: "CHAT_INDEX_UNAVAILABLE",
    });
  }
}

function writeIndex(sessionId, conversations) {
  const file = indexPath(sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const serialized = JSON.stringify({ conversations }, null, 2);
  fs.writeFileSync(temp, serialized, { mode: 0o600 });
  replaceMemoryFile(temp, file);
  trackFile(file, serialized);
}

function list(sessionId) {
  const conversations = readIndex(sessionId);
  if (!conversations.some((item) => item.id === LEGACY_CONVERSATION_ID)) {
    const legacyHistory = path.join(SESSIONS_DIR, sessionId, "chat-history.jsonl");
    if (fs.existsSync(legacyHistory)) {
      const lines = fs.readFileSync(legacyHistory, "utf8").split("\n").filter(Boolean);
      const firstUser = lines.map((line) => { try { return JSON.parse(line); } catch { return null; } }).find((message) => message?.role === "user");
      if (firstUser) {
      conversations.push({
        id: LEGACY_CONVERSATION_ID,
        title: String(firstUser?.content || "Previous chat").replace(/\s+/g, " ").slice(0, 64),
        createdAt: firstUser?.at || new Date(0).toISOString(),
        updatedAt: fs.statSync(legacyHistory).mtime.toISOString(),
      });
      writeIndex(sessionId, conversations);
      }
    }
  }
  return conversations.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

// Device saves only need membership. Avoid sorting the full chat list or
// scanning a legacy transcript when checking a named conversation.
function hasConversation(sessionId, conversationId) {
  const entries = conversationId === LEGACY_CONVERSATION_ID ? list(sessionId) : readIndex(sessionId);
  return entries.some(item => item.id === conversationId);
}

function create(sessionId) {
  const conversations = readIndex(sessionId);
  const at = new Date().toISOString();
  const conversation = { id: randomUUID(), title: "New chat", createdAt: at, updatedAt: at };
  conversations.push(conversation);
  writeIndex(sessionId, conversations);
  return conversation;
}

function resolveSessionId(sessionId, conversationId = LEGACY_CONVERSATION_ID) {
  assertSessionId(sessionId);
  const id = conversationId || LEGACY_CONVERSATION_ID;
  if (id !== LEGACY_CONVERSATION_ID && !CONVERSATION_ID_PATTERN.test(id)) throw new Error("Invalid conversation id.");
  const index = readIndex(sessionId);
  if (id !== LEGACY_CONVERSATION_ID && !index.some((item) => item.id === id)) throw new Error("Conversation not found.");
  return id === LEGACY_CONVERSATION_ID ? sessionId : `${sessionId}_${id.replace(/-/g, "")}`;
}

function promptTitle(content) {
  const text = String(content || "").replace(/\s+/g, " ").trim() || "New chat";
  const chars = Array.from(text);
  if (chars.length <= 80) return text;
  return chars.slice(0, 79).join("").replace(/\s+\S*$/, "") + "…";
}

function touch(sessionId, conversationId, role, content, { previousFirstPrompt } = {}) {
  const id = conversationId || LEGACY_CONVERSATION_ID;
  const conversations = readIndex(sessionId);
  let conversation = conversations.find((item) => item.id === id);
  if (!conversation) {
    if (id !== LEGACY_CONVERSATION_ID) return;
    const at = new Date().toISOString();
    conversation = { id, title: "New chat", createdAt: at, updatedAt: at };
    conversations.push(conversation);
  }
  // Older indexes have no title metadata. Preserve a title that differs
  // from the original first prompt, since it may have been set manually.
  const editingAutoTitle = previousFirstPrompt != null &&
    [promptTitle(previousFirstPrompt), previousFirstPrompt.replace(/\s+/g, " ").trim().slice(0, 64)].includes(conversation.title);
  if (role === "user" && !conversation.customTitle && (conversation.title === "New chat" || editingAutoTitle)) {
    conversation.title = promptTitle(content);
  }
  conversation.updatedAt = new Date().toISOString();
  writeIndex(sessionId, conversations);
}

function rename(sessionId, conversationId, title) {
  assertSessionId(sessionId);
  const id = conversationId || LEGACY_CONVERSATION_ID;
  if (id !== LEGACY_CONVERSATION_ID && !CONVERSATION_ID_PATTERN.test(id)) throw new Error("Invalid conversation id.");
  const normalizedTitle = String(title || "").replace(/\s+/g, " ").trim();
  if (!normalizedTitle) throw new Error("Chat title cannot be empty.");
  if (Array.from(normalizedTitle).length > 80) throw new Error("Chat title must be 80 characters or fewer.");

  const conversations = readIndex(sessionId);
  const conversation = conversations.find((item) => item.id === id);
  if (!conversation) throw new Error("Conversation not found.");
  conversation.title = normalizedTitle;
  conversation.customTitle = true;
  conversation.updatedAt = new Date().toISOString();
  writeIndex(sessionId, conversations);
  return conversation;
}

function setPinned(sessionId, conversationId, pinned) {
  assertSessionId(sessionId);
  const id = conversationId || LEGACY_CONVERSATION_ID;
  if (id !== LEGACY_CONVERSATION_ID && !CONVERSATION_ID_PATTERN.test(id)) throw new Error("Invalid conversation id.");
  if (typeof pinned !== "boolean") throw new Error("Pinned must be true or false.");
  const conversations = readIndex(sessionId);
  const conversation = conversations.find((item) => item.id === id);
  if (!conversation) throw new Error("Conversation not found.");
  conversation.pinned = pinned;
  writeIndex(sessionId, conversations);
  return conversation;
}

function remove(sessionId, conversationId) {
  const conversations = readIndex(sessionId);
  const remaining = conversations.filter(item => item.id !== conversationId);
  if (remaining.length === conversations.length) throw new Error("Conversation not found.");
  writeIndex(sessionId, remaining);
}

module.exports = { list, hasConversation, create, rename, setPinned, resolveSessionId, touch, remove, LEGACY_CONVERSATION_ID };
