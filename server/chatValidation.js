const MAX_CHAT_MESSAGE_CHARS = 120000;

function validateChatMessage(message, { required = true } = {}) {
  if (message === undefined && !required) return null;
  if (typeof message !== "string" || (required && !message.trim())) {
    return { status: 400, error: "message (string) is required" };
  }
  if (message.length > MAX_CHAT_MESSAGE_CHARS) {
    return { status: 413, error: `message is too long (max ${MAX_CHAT_MESSAGE_CHARS.toLocaleString()} characters)` };
  }
  return null;
}

module.exports = { MAX_CHAT_MESSAGE_CHARS, validateChatMessage };
