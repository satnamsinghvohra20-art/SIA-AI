"use strict";

const { createHash } = require("node:crypto");
const { parseWhatsAppMessageRequest, isShortMessageCommand } = require("./whatsappIntent");
const browserBridge = require("./deviceControl/browserBridge");
const mobileBridge = require("./deviceControl/mobileBridge");

// Only user-facing endpoints call this. A planner or a tool-generated message
// cannot inherit permission from the original chat or an earlier turn.
const submissions = new Map();
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const duplicate = {
  code: "DUPLICATE_SEND",
  error: "This WhatsApp request was already submitted. Check the chat before trying again. I did not send it twice.",
};

function isSendCommand(instruction) {
  const command = String(instruction || "").trim()
    .replace(/^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:-]+)?/i, "")
    .replace(/^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+|i\s+(?:want|need)\s+you\s+to\s+)?(?:please\s+)?/i, "");
  if (isShortMessageCommand(command)) return true;
  return /^(?:send|text|message|tell|dm|(?:open|launch|go\s+to)\s+whatsapp\s+(?:and\s+then|and|then)\s+(?:please\s+)?(?:send|message|text))\s/i.test(command)
    && /\bwhatsapp\b/i.test(command);
}

function claim(sessionId, id, parsed) {
  const now = Date.now();
  for (const [key, expiry] of submissions) if (expiry <= now) submissions.delete(key);
  // Older tabs and voice clients do not include a per-submit identifier.
  // Suppress rapid replays there without storing raw message text.
  const token = id ? id.toLowerCase() : createHash("sha256")
    .update(JSON.stringify([parsed.number || parsed.to.toLowerCase(), parsed.message])).digest("hex");
  const key = sessionId + "/" + token;
  if (submissions.has(key)) return false;
  submissions.set(key, now + (id ? 600_000 : 30_000));
  return true;
}

function prepareWhatsAppSubmission(sessionId, body, instruction, parsed, { formSend = false } = {}) {
  const review = { parsedWhatsAppRequest: parsed, explicitWhatsAppSend: false };
  if (!parsed?.recognized || parsed.error || !parsed.to || !parsed.message ||
      body.reviewBeforeSend === true || body.editedMessageId || body.files?.length) return review;
  const id = body.whatsAppSendId;
  if (id !== undefined && (typeof id !== "string" || !uuid.test(id))) return review;
  if (!formSend) {
    if (body.workflow || !isSendCommand(instruction)) return review;
    // Reparse the user's words with just the resolved name. Reject a different
    // contact returned by the browser, or text supplied by a prior clarification.
    const exact = parseWhatsAppMessageRequest(instruction, { contactName: parsed.to });
    if (exact.to?.toLowerCase() !== parsed.to.toLowerCase() || exact.message !== parsed.message) {
      return { ...review, parsedWhatsAppRequest: { recognized: true,
        error: "The contact or message did not match your WhatsApp command. Nothing was sent." } };
    }
  }
  // Do not consume a submission if there is nowhere to send it.
  if (!browserBridge.isConnected(sessionId) && !mobileBridge.isDeviceConnected(sessionId)) {
    return { ...review, parsedWhatsAppRequest: { recognized: true,
      error: "Nothing was sent because no browser or Android companion is connected to this SIA chat. In this browser, open the SIA Companion extension and choose Reconnect to SIA. Check Device Control for “Browser companion connected” before retrying." } };
  }
  if (!claim(sessionId, id, parsed)) return { duplicate };
  return { parsedWhatsAppRequest: parsed, explicitWhatsAppSend: true };
}

function whatsAppRouting(submission) {
  const direct = submission.explicitWhatsAppSend;
  const blocked = Boolean(submission.parsedWhatsAppRequest?.error);
  return {
    category: "device_control", classifiedBy: "whatsapp_intent",
    model: direct ? "direct-whatsapp" : blocked ? "whatsapp-contact" : "approval-gated-whatsapp",
    modelLabel: direct ? "WhatsApp · Direct send" : blocked ? "WhatsApp contact check" : "WhatsApp · Review",
    why: direct ? "SIA checks the recipient, message and outgoing receipt."
      : blocked ? "SIA could not verify the request." : "Review the recipient and exact message before sending.",
  };
}

module.exports = { prepareWhatsAppSubmission, whatsAppRouting };
