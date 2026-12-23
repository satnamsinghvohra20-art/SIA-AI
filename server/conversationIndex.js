// A missing file is normal for a new owner. An existing file which cannot
// be decoded must never be interpreted as permission to start over.
const CONVERSATION_ID_PATTERN = /^[a-f0-9-]{36}$/i;
const LEGACY_CONVERSATION_ID = "default";

function parseConversationIndex(content) {
  const parsed = JSON.parse(content);
  const seen = new Set();
  if (!Array.isArray(parsed?.conversations)) throw new Error("Missing conversation list.");
  for (const item of parsed.conversations) {
    const id = item?.id;
    if (typeof id !== "string" || (id !== LEGACY_CONVERSATION_ID && !CONVERSATION_ID_PATTERN.test(id))
      || seen.has(id) || (item.title != null && typeof item.title !== "string")) {
      throw new Error("Invalid conversation entry.");
    }
    seen.add(id);
  }
  return parsed.conversations;
}

module.exports = { parseConversationIndex, CONVERSATION_ID_PATTERN, LEGACY_CONVERSATION_ID };
