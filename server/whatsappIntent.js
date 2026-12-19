"use strict";

const { normalizeDeviceRequest } = require("./classifier");
const browserBridge = require("./deviceControl/browserBridge");
const { logStructuredEvent } = require("./structuredLogger");

const MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?whatsapp\s+message\b\s*(.*)$/i;
const OPEN_WHATSAPP_MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:open|launch|go\s+to)\s+whatsapp\s+(?:and\s+then|and|then)\s+(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?(?:message\s+)?(?:to\s+)?(.+)$/i;
const RECIPIENT_FIRST_MESSAGE_REQUEST = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s+(?:saying|that|with\s+(?:the\s+)?message|:\s*)\s*(?<message>[\s\S]+)$/iu;
const RECIPIENT_FIRST_MISSING_MESSAGE = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s*[.!?]*$/iu;
const RECIPIENT_ON_WHATSAPP = /^(?:please\s+)?(?:send|text|message|tell|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:on|via|through)\s+whatsapp(?:\s+(?:saying|that))?\s*[:,-]?\s*(?<message>[\s\S]+)$/iu;
const MESSAGE_FIRST_ON_WHATSAPP = /^(?:please\s+)?(?:send|text|message)\s+(?<message>[\s\S]+?)\s+to\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+on\s+whatsapp[.!?]*$/iu;
const MAX_CONTACT_NAME_WORDS = 8;

function cleanMessage(value) {
  return String(value || "").replace(/^(?:[:,-]\s*)/, "").replace(/(["'])([\s\S]*)\1$/, "$2").trim();
}

function cleanRecipient(value) {
  return String(value || "").replace(/^to\s+/i, "").replace(/[,:;]+$/, "").trim();
}

function matchingContactPrefix(remainder, contactName) {
  const name = cleanRecipient(contactName);
  if (!name) return null;
  const normalizedRemainder = remainder.replace(/^to\s+/i, "").trim();
  const prefix = normalizedRemainder.slice(0, name.length);
  if (prefix.toLocaleLowerCase() !== name.toLocaleLowerCase()) return null;
  const rest = normalizedRemainder.slice(name.length);
  if (rest && !/^[\s,:;.!?\-]/u.test(rest)) return null;
  return { to: name, message: cleanMessage(rest) };
}

function contactSearchCandidates(remainder) {
  const hasToMarker = /^to\s+/i.test(remainder);
  const words = remainder.replace(/^to\s+/i, "").trim().split(/\s+/u).filter(Boolean);
  if (words.length < 2 || (!hasToMarker && words.length < 3)) return [];
  const candidates = [];
  const minWords = 1;
  for (let length = Math.min(words.length, MAX_CONTACT_NAME_WORDS); length >= minWords; length -= 1) {
    candidates.push(words.slice(0, length).join(" ").replace(/[,:;.!?]+$/u, ""));
  }
  return [...new Set(candidates.filter(Boolean))];
}

function parseWhatsAppMessageRequest(instruction, { contactName = "" } = {}) {
  const text = normalizeDeviceRequest(instruction);
  const recipientOnWhatsApp = text.match(RECIPIENT_ON_WHATSAPP);
  if (recipientOnWhatsApp) {
    const to = cleanRecipient(recipientOnWhatsApp.groups.to);
    const message = cleanMessage(recipientOnWhatsApp.groups.message);
    if (to && message) return { recognized: true, to, message };
  }
  const messageFirstOnWhatsApp = text.match(MESSAGE_FIRST_ON_WHATSAPP);
  if (messageFirstOnWhatsApp) {
    const to = cleanRecipient(messageFirstOnWhatsApp.groups.to);
    const message = cleanMessage(messageFirstOnWhatsApp.groups.message);
    if (to && message) return { recognized: true, to, message };
  }

  const recipientFirstMatch = text.match(RECIPIENT_FIRST_MESSAGE_REQUEST);
  if (recipientFirstMatch) {
    const recipient = cleanRecipient(recipientFirstMatch.groups.to);
    const message = cleanMessage(recipientFirstMatch.groups.message);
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
  if (!remainder) {
    return { recognized: true, error: "Tell me the WhatsApp contact and the message to send." };
  }

  const taskConnector = /\s+(?:and\s+then|then|after\s+that|and\s+also|and)\s+(?=(?:open|launch|start|play|search|find|send|text|message|call|create|delete|run|take|lock|close)\b)/i;
  const hasExplicitMessageBoundary = /:|,|\b(?:saying|that)\b|^(?:"[^"]+"|'[^']+')\s/.test(remainder);
  if (!hasExplicitMessageBoundary && taskConnector.test(remainder)) return { recognized: false };

  let recipient = "";
  let message = "";
  const quotedName = remainder.match(/^(?:to\s+)?(?:"([^"]+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’)\s*(?::|,)?\s+(.+)$/iu);
  const explicitSeparator = remainder.match(/^(?:to\s+)?(.+?)\s*(?::|,|[.!?]\s+|\s+(?:saying|that)\s+)(.+)$/iu);

  if (quotedName) {
    recipient = (quotedName[1] || quotedName[2] || quotedName[3] || quotedName[4]).trim();
    message = quotedName[5].trim();
  } else if (explicitSeparator) {
    recipient = explicitSeparator[1].trim();
    message = explicitSeparator[2].trim();
  } else if (contactName) {
    const resolved = matchingContactPrefix(remainder, contactName);
    if (resolved) ({ to: recipient, message } = resolved);
  } else {
    const candidates = contactSearchCandidates(remainder);
    if (candidates.length) {
      return { recognized: true, contactResolutionRequired: true, contactSearchCandidates: candidates };
    }
    const firstWord = remainder.match(/^(\S+)\s+([\s\S]+)$/u);
    if (firstWord) {
      recipient = firstWord[1].trim();
      message = firstWord[2].trim();
    }
  }

  recipient = cleanRecipient(recipient);
  message = cleanMessage(message);
  if (!recipient || !message) {
    return {
      recognized: true,
      error: "Please include both the WhatsApp contact and message. For a multi-word contact, say ‘to [contact name], message [text]’ or use a colon, for example: send WhatsApp message to ‘Anuj Singh’: hello.",
    };
  }

  return { recognized: true, to: recipient, message };
}

async function resolveWhatsAppMessageRequest(instruction, sessionId) {
  const parsed = parseWhatsAppMessageRequest(instruction);
  if (!parsed.contactResolutionRequired) return parsed;

  if (!sessionId || !browserBridge.isConnected(sessionId)) {
    return {
      recognized: true,
      error: "I need the connected WhatsApp Companion to match a multi-word recipient against your contacts. Connect it, or say ‘to [contact name], message [text]’ with a comma or colon. No message was sent.",
    };
  }

  try {
    const result = await browserBridge.sendCommand(sessionId, "resolve_whatsapp_contact", {
      candidates: parsed.contactSearchCandidates,
    });
    if (result?.available === false) {
      return {
        recognized: true,
        error: "I couldn't access your WhatsApp contacts because no WhatsApp Web tab is open in this browser. Open WhatsApp Web and keep the SIA Companion connected, then retry. No message was sent.",
      };
    }
    if (result?.ambiguous) {
      const names = Array.isArray(result.matches) ? result.matches.slice(0, 4).join(", ") : "";
      return {
        recognized: true,
        error: names
          ? `I found more than one WhatsApp contact matching that name (${names}). Please specify the exact contact. No message was sent.`
          : "I found more than one WhatsApp contact with that name. Please specify the exact contact. No message was sent.",
      };
    }
    if (!result?.contact) {
      return {
        recognized: true,
        error: "I couldn't match the recipient to a WhatsApp contact. Check the name, or say ‘to [contact name], message [text]’ with a comma or colon. No message was sent.",
      };
    }

    const resolved = parseWhatsAppMessageRequest(instruction, { contactName: result.contact });
    if (!resolved.recognized || resolved.error || resolved.contactResolutionRequired) {
      return {
        recognized: true,
        error: "I matched the contact but couldn't safely separate the message text. Please repeat it as ‘message [text] to [contact name]’ or put a colon after the recipient. No message was sent.",
      };
    }
    return resolved;
  } catch (error) {
    const detail = String(error?.message || "").replace(/\s+/g, " ").trim().slice(0, 180);
    const code = /timed?\s*out/i.test(detail)
      ? "COMPANION_TIMEOUT"
      : /permission|not allowed|cannot access/i.test(detail)
        ? "COMPANION_PERMISSION"
        : /socket|connection|closing|closed/i.test(detail)
          ? "COMPANION_DISCONNECTED"
          : /script|receiver|attach|respond/i.test(detail)
            ? "WHATSAPP_PAGE_SCRIPT_UNAVAILABLE"
            : "CONTACT_LOOKUP_FAILED";
    logStructuredEvent("whatsapp.contact_lookup", { status: "failed", code });
    const explanation = code === "COMPANION_TIMEOUT"
      ? "The WhatsApp contact lookup timed out. Keep WhatsApp Web open and retry."
      : code === "COMPANION_PERMISSION"
        ? "The SIA Companion cannot access WhatsApp Web. Enable its WhatsApp site access, then retry."
        : code === "COMPANION_DISCONNECTED"
          ? "The browser Companion disconnected during contact lookup. Reload the SIA tab to reconnect, then retry."
          : code === "WHATSAPP_PAGE_SCRIPT_UNAVAILABLE"
            ? "SIA Companion could not reach WhatsApp Web's page script. Refresh the existing WhatsApp tab, then retry."
            : detail
              ? `WhatsApp contact lookup failed: ${detail}.`
              : "WhatsApp contact lookup failed for an unknown reason.";
    return {
      recognized: true,
      error: `${explanation} No message was sent.`,
    };
  }
}

module.exports = { parseWhatsAppMessageRequest, resolveWhatsAppMessageRequest };
