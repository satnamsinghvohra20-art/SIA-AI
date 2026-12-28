const SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_ID = /^[a-f0-9-]{36}$/i;

function toMemoryRecords(backup) {
  if (!backup || backup.schemaVersion !== 1 || typeof backup.sessionId !== "string" || !SESSION_ID.test(backup.sessionId)) {
    throw new Error("The backup is missing a supported schema version or valid SIA session id.");
  }
  if (!backup.knowledge || typeof backup.knowledge !== "object" || !Array.isArray(backup.conversations)) {
    throw new Error("The backup does not contain valid SIA knowledge and conversation data.");
  }

  const ownerSessionId = backup.sessionId;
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
    const messages = Array.isArray(item.messages) ? item.messages : [];
    const state = item.state && typeof item.state === "object" ? item.state : {};
    conversations.push(conversation);
    records.push(
      { key: `sessions/${sessionId}/brain-state.json`, content: JSON.stringify(state, null, 2) },
      { key: `sessions/${sessionId}/chat-history.jsonl`, content: messages.map((message) => JSON.stringify(message)).join("\n") + (messages.length ? "\n" : "") },
    );
  }

  records.push({
    key: `sessions/${ownerSessionId}/conversations.json`,
    content: JSON.stringify({ conversations }, null, 2),
  });
  return records;
}

module.exports = { toMemoryRecords };
