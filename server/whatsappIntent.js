"use strict";

const { normalizeDeviceRequest } = require("./classifier");

const MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?whatsapp\s+message\b\s*(.*)$/i;
const OPEN_WHATSAPP_MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:open|launch|go\s+to)\s+whatsapp\s+(?:and\s+then|and|then)\s+(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?(?:message\s+)?(?:to\s+)?(.+)$/i;
const RECIPIENT_FIRST_MESSAGE_REQUEST = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s+(?:saying|that|with\s+(?:the\s+)?message|:\s*)\s*(?<message>[\s\S]+)$/iu;
const RECIPIENT_FIRST_MISSING_MESSAGE = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s*[.!?]*$/iu;

function parseWhatsAppMessageRequest(instruction) {
  const text = normalizeDeviceRequest(instruction);
  const recipientFirstMatch = text.match(RECIPIENT_FIRST_MESSAGE_REQUEST);
  if (recipientFirstMatch) {
    const recipient = recipientFirstMatch.groups.to.replace(/[,:;]+$/, "").trim();
    const message = recipientFirstMatch.groups.message.replace(/^(?:[:,-]\s*)/, "").replace(/(["'])([\s\S]*)\1$/, "$2").trim();
    if (recipient && message) return { recognized: true, to: recipient, message };
  }
  const recipientFirstMissing = text.match(RECIPIENT_FIRST_MISSING_MESSAGE);
  if (recipientFirstMissing) {
    return { recognized: true, error: "Please include the message you want sent to this WhatsApp contact." };
  }
  const match = text.match(MESSAGE_REQUEST);
  const openAndMessageMatch = text.match(OPEN_WHATSAPP_MESSAGE_REQUEST);
  if (!match && !openAndMessageMatch) return { recognized: false };

  let remainder = (match?.[1] || openAndMessageMatch?.[1] || "").trim();
  remainder = remainder.replace(/^to\s+/i, "");
  if (!remainder) {
    return { recognized: true, error: "Tell me the WhatsApp contact and the message to send." };
  }

  const taskConnector = /\s+(?:and\s+then|then|after\s+that|and\s+also|and)\s+(?=(?:open|launch|start|play|search|find|send|text|message|call|create|delete|run|take|lock|close)\b)/i;
  const hasExplicitMessageBoundary = /:|,|\b(?:saying|that)\b|^(?:"[^"]+"|'[^']+')\s/.test(remainder);
  if (!hasExplicitMessageBoundary && taskConnector.test(remainder)) return { recognized: false };

  let recipient = "";
  let message = "";
  const quotedName = remainder.match(/^(?:"([^"]+)"|'([^']+)')\s*(?::|,)?\s+(.+)$/);
  const separated = remainder.match(/^(.+?)\s*(?::|,|\.\s+|\s+(?:saying|that)\s+)\s*(.+)$/i);

  if (quotedName) {
    recipient = (quotedName[1] || quotedName[2]).trim();
    message = quotedName[3].trim();
  } else if (separated) {
    recipient = separated[1].trim();
    message = separated[2].trim();
  } else {
    // The compact form used in chat/voice is unambiguous for a one-word
    // contact: "send WhatsApp message Anuj hello". Multi-word names should
    // use quotes or a colon, e.g. "Anuj Singh: hello".
    const firstWord = remainder.match(/^(\S+)\s+([\s\S]+)$/);
    if (firstWord) {
      recipient = firstWord[1].trim();
      message = firstWord[2].trim();
    }
  }

  recipient = recipient.replace(/^to\s+/i, "").replace(/[,:;]+$/, "").trim();
  message = message.replace(/^(["'])([\s\S]*)\1$/, "$2").trim();

  if (!recipient || !message) {
    return {
      recognized: true,
      error: "Please include both the WhatsApp contact and message. For a multi-word contact, use quotes or a colon, for example: send WhatsApp message \"Anuj Singh\": hello.",
    };
  }

  return { recognized: true, to: recipient, message };
}

module.exports = { parseWhatsAppMessageRequest };
