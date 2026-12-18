const { prepareMediaIntent } = require("../mediaIntent");

async function dispatchDeviceMediaIntent(instruction, { mediaProvider, ownerId } = {}) {
  const mediaReply = await prepareMediaIntent(instruction, mediaProvider, ownerId);
  if (!mediaReply) return null;

  const failed = Boolean(mediaReply.error);
  return {
    status: failed ? "error" : "done",
    finalAnswer: mediaReply.answer,
    log: [{ type: failed ? "error" : "final", content: mediaReply.answer }],
    pendingConfirmation: null,
    mediaIntent: mediaReply.intent,
    ...(failed ? { error: mediaReply.error } : {}),
  };
}

module.exports = { dispatchDeviceMediaIntent };
