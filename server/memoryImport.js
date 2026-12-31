const { parseConversationIndex } = require("./conversationIndex");

const SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function toMemoryRecords(backup) {
  if (!backup || backup.schemaVersion !== 1 || typeof backup.sessionId !== "string" || !SESSION_ID.test(backup.sessionId)) {
    throw new Error("The backup is missing a supported schema version or valid SIA session id.");
  }
  if (!isObject(backup.knowledge) || !Array.isArray(backup.conversations)) {
    throw new Error("The backup does not contain valid SIA knowledge and conversation data.");
  }

  const ownerSessionId = backup.sessionId;
  const seen = new Set();
  const conversations = [];
  const records = [
    { key: `sessions/${ownerSessionId}/knowledge.json`, content: JSON.stringify(backup.knowledge, null, 2) },
  ];

  for (const item of backup.conversations) {
    const conversation = item?.conversation;
    if (!conversation || typeof conversation.id !== "string") throw new Error("A saved conversation is missing its id.");
    if (conversation.id !== "default" && !CONVERSATION_ID.test(conversation.id)) throw new Error("A saved conversation has an invalid id.");
    const sessionId = conversation.id === "default"
      ? ownerSessionId
      : `${ownerSessionId}_${conversation.id.replace(/-/g, "")}`;
    if (seen.has(sessionId.toLowerCase())) throw new Error("A conversation id is repeated.");
    seen.add(sessionId.toLowerCase());
    const { messages, state } = item;
    if (!isObject(state) || !Array.isArray(messages) || messages.some(message =>
      !isObject(message) || typeof message.role !== "string" || typeof message.content !== "string")) {
      throw new Error("The backup contains a missing or invalid state or transcript.");
    }
    conversations.push(conversation);
    records.push(
      { key: `sessions/${sessionId}/brain-state.json`, content: JSON.stringify(state, null, 2) },
      { key: `sessions/${sessionId}/chat-history.jsonl`, content: messages.map((message) => JSON.stringify(message)).join("\n") + (messages.length ? "\n" : "") },
    );
  }

  const index = JSON.stringify({ conversations }, null, 2);
  parseConversationIndex(index);
  records.push({
    key: `sessions/${ownerSessionId}/conversations.json`,
    content: index,
  });
  return records;
}

// One transaction, with no partial writes when the database rejects a row.
// A full snapshot needs an unused destination. A session import refuses to
// replace existing keys unless the operator explicitly requests replacement.
async function importRecords(sql, records, { fresh = false, replace = false } = {}) {
  if (!Array.isArray(records) || !records.length || (fresh && replace)) {
    throw new Error("Invalid restore request.");
  }
  const createTable = `CREATE TABLE ${fresh ? "" : "IF NOT EXISTS "}sia_memory_files (
    file_key TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;
  const conflict = replace
    ? " ON CONFLICT (file_key) DO UPDATE SET content = EXCLUDED.content, updated_at = EXCLUDED.updated_at"
    : "";
  const insert = `INSERT INTO sia_memory_files (file_key, content, updated_at)
    SELECT item.key, item.content, COALESCE(item.updated_at, NOW())
    FROM jsonb_to_recordset($1::jsonb) AS item(key text, content text, updated_at timestamptz)
    WHERE true${conflict}`;
  await sql.transaction([sql.query(createTable), sql.query(insert, [JSON.stringify(records)])]);
}

module.exports = { toMemoryRecords, importRecords };
