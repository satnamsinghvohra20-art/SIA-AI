"use strict";

const { normalizeDeviceRequest } = require("./classifier");
const browserBridge = require("./deviceControl/browserBridge");
const { logStructuredEvent } = require("./structuredLogger");

const MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?whatsapp\s+(?:(?:message|text)\b\s*|(?=to\s+))(.*)$/i;
const OPEN_WHATSAPP_MESSAGE_REQUEST = /^(?:(?:hey|hi|okay|ok)\s+)?(?:sia[\s,:]+)?(?:open|launch|go\s+to)\s+whatsapp\s+(?:and\s+then|and|then)\s+(?:please\s+)?(?:send|text|message)\s+(?:a\s+)?(?:message\s+)?(?:to\s+)?(.+)$/i;
const RECIPIENT_FIRST_MESSAGE_REQUEST = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s+(?:saying|that|with\s+(?:the\s+)?message|:\s*)\s*(?<message>[\s\S]+)$/iu;
const RECIPIENT_FIRST_MISSING_MESSAGE = /^(?:send|text|message|dm)\s+(?<to>[\p{L}\p{N}][\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:a\s+)?whatsapp\s+(?:message|text)\s*[.!?]*$/iu;
const MESSAGE_TO_CONTACT_ON_WHATSAPP = /^(?:please\s+)?(?:send|text|message|dm)\s+(?:a\s+)?(?:whatsapp\s+)?message\s+to\s+(?<to>[\s\S]+?)\s+on\s+whatsapp(?:\s+(?:saying|that))?\s*[:,-]?\s*(?<message>[\s\S]+)$/iu;
const RECIPIENT_ON_WHATSAPP = /^(?:please\s+)?(?:send|text|message|tell|dm)\s+(?:to\s+)?(?<to>"[^"]+"|'[^']+'|“[^”]+”|‘[^’]+’|[+\p{L}\p{N}][+\p{L}\p{N}\s.'’()-]{0,80}?)\s+(?:on|via|through)\s+whatsapp(?:\s+(?:saying|that))?\s*[:,-]?\s*(?<message>[\s\S]+)$/iu;
const MESSAGE_FIRST_ON_WHATSAPP = /^(?:please\s+)?(?:send|text|message)\s+(?<message>[\s\S]+?)\s+to\s+(?<to>[+\p{L}\p{N}][+\p{L}\p{N}\s.'’()-]{0,80}?)\s+on\s+whatsapp[.!?]*$/iu;
const MAX_CONTACT_NAME_WORDS = 8;
const CONTACT_CLARIFICATION_TTL_MS = 5 * 60 * 1000;
const pendingContactClarifications = new Map();

function phoneNumberFromClarification(instruction) {
  const text = normalizeDeviceRequest(instruction).normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
  const match = text.match(/^(?:(?:the\s+)?(?:phone|mobile|whatsapp)?\s*(?:number\s*)?(?:is\s*)?[:,-]?\s*)?(\+?[\d(][\d\s().-]{5,}\d)$/i);
  if (!match) return "";
  let digits = match[1].replace(/\D/g, "");
  // WhatsApp's direct-chat URL consumes digits only. A leading plus or 00
  // marks an international number. The product also accepts a ten-digit
  // Indian mobile beginning 6–9, matching the customer follow-up form.
  if (match[1].trim().startsWith("+")) return digits.length >= 7 && digits.length <= 15 ? digits : "";
  if (digits.startsWith("00") && digits.length >= 9 && digits.length <= 17) {
    const internationalDigits = digits.slice(2);
    return internationalDigits.length >= 7 && internationalDigits.length <= 15 ? internationalDigits : "";
  }
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) digits = `91${digits.slice(1)}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : "";
}

function looksLikeUnqualifiedPhone(instruction) {
  const text = normalizeDeviceRequest(instruction).normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
  const digits = text.replace(/\D/g, "");
  return /^[\d\s().+-]+$/u.test(text) && digits.length >= 7 && digits.length <= 15;
}

function numericRecipientAndMessage(remainder) {
  const tokens = String(remainder || "").trim().split(/\s+/u).filter(Boolean);
  let boundary = 0;
  while (boundary < tokens.length) {
    const normalizedToken = tokens[boundary].normalize("NFKC")
      .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
      .replace(/[‐‑‒–—−﹘﹣－]/g, "-");
    if (!/^[+\d().-]+[:,;]?$/u.test(normalizedToken)) break;
    boundary += 1;
  }
  if (boundary === 0 || boundary === tokens.length) return null;
  const recipient = tokens.slice(0, boundary).join(" ").replace(/[:,;]$/, "");
  const digits = recipient.normalize("NFKC").replace(/[‐‑‒–—−﹘﹣－]/g, "-").replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return { to: recipient, message: tokens.slice(boundary).join(" ").trim() };
}

function contactNameFromClarification(instruction) {
  const text = normalizeDeviceRequest(instruction).trim().replace(/^(?:the\s+)?(?:contact|person|name)\s+(?:is\s+)?/i, "");
  if (!text || text.length > 100 || /[\d@:/\\]/u.test(text)) return "";
  if (/^(?:open|launch|start|play|search|find|send|text|message|call|create|delete|run|take|lock|close|mute|unmute|pause|resume)\b/i.test(text)) return "";
  if (!/^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(text)) return "";
  const words = text.split(/\s+/u).filter(Boolean);
  return words.length <= MAX_CONTACT_NAME_WORDS ? text : "";
}

function prunePendingClarifications() {
  const now = Date.now();
  for (const [sessionId, clarification] of pendingContactClarifications) {
    if (clarification.expiresAt <= now) pendingContactClarifications.delete(sessionId);
  }
}

function rememberContactClarification(sessionId, value) {
  prunePendingClarifications();
  pendingContactClarifications.set(sessionId, {
    ...value,
    expiresAt: Date.now() + CONTACT_CLARIFICATION_TTL_MS,
  });
}

function cleanMessage(value) {
  return String(value || "").trim().replace(/^(?:[.,:;!?-]\s*)/, "").replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
}

function cleanRecipient(value) {
  return String(value || "").replace(/^to\s+/i, "").replace(/[,:;.!?]+$/, "").trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)'|“([\s\S]*)”|‘([\s\S]*)’)$/u, (_, double, single, curlyDouble, curlySingle) => double ?? single ?? curlyDouble ?? curlySingle);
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
  const text = normalizeDeviceRequest(instruction, { preserveEnding: true });
  const missingMessage = { recognized: true, error: "Please include the message you want sent to this WhatsApp contact." };
  if (/^(?:send|text|message|dm)\s+(?:a\s+)?(?:whatsapp\s+)?message\s+to\s+[^,:;!?]+\s+(?:on|via|through)\s+whatsapp[.!?]*$/iu.test(text)) {
    return missingMessage;
  }
  const messageToContact = text.match(MESSAGE_TO_CONTACT_ON_WHATSAPP);
  if (messageToContact) {
    const to = cleanRecipient(messageToContact.groups.to);
    const message = cleanMessage(messageToContact.groups.message);
    if (to && message) return { recognized: true, to, message };
  }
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
  if (recipientFirstMissing) return missingMessage;

  const match = text.match(MESSAGE_REQUEST);
  const openAndMessageMatch = text.match(OPEN_WHATSAPP_MESSAGE_REQUEST);
  if (!match && !openAndMessageMatch) return { recognized: false };

  let remainder = (match?.[1] || openAndMessageMatch?.[1] || "").trim();
  if (!remainder) {
    return { recognized: true, error: "Tell me the WhatsApp contact and the message to send." };
  }
  const numericRequest = numericRecipientAndMessage(remainder.replace(/^to\s+/i, ""));
  if (numericRequest) {
    const digits = numericRequest.to.normalize("NFKC").replace(/[‐‑‒–—−﹘﹣－]/g, "-").replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) {
      return { recognized: true, error: "Use a complete WhatsApp number with its country code (7 to 15 digits). Nothing was sent." };
    }
    return { recognized: true, to: numericRequest.to, message: numericRequest.message };
  }
  const target = remainder.replace(/^to\s+/i, "").trim();
  if (/^(?:"[^"]+"|'[^']+'|“[^”]+”|‘[^’]+’|[+()\d.\s-]+)[.!?:,]*$/u.test(target) ||
      /^[^,:;!?]+[,:]$/u.test(target) || (/^to\s+/i.test(remainder) && !/\s/.test(target) && !/[:,]/.test(target))) {
    return missingMessage;
  }

  const taskConnector = /\s+(?:and\s+then|then|after\s+that|and\s+also|and)\s+(?=(?:open|launch|start|play|search|find|send|text|message|call|create|delete|run|take|lock|close)\b)/i;
  const hasExplicitMessageBoundary = /:|\b(?:saying|that)\b|^(?:"[^"]+"|'[^']+')\s/.test(remainder)
    || (/^to\s+/i.test(remainder) && /(?:,|[.!?])\s+\S/u.test(remainder));
  if (!hasExplicitMessageBoundary && taskConnector.test(remainder)) return { recognized: false };

  let recipient = "";
  let message = "";
  const quotedName = remainder.match(/^(?:to\s+)?(?:"([^"]+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’)\s*(?::|,)?\s+(.+)$/iu);
  // In voice transcripts the first comma often follows "Hi [name]".
  // Check only the complete name before the greeting, never a shorter
  // contact or a name that includes part of the dictated message.
  const greeting = target.match(/^([\p{L}\p{M}\p{N}'’()-]+(?:\s+[\p{L}\p{M}\p{N}'’()-]+){0,7}?)\s+(?:hi|hey|hello|namaste)\b/iu);
  const explicitSeparator = remainder.match(/^to\s+(.+?)\s*(?::|,|[.!?]\s+|\s+(?:saying|that)\s+)(.+)$/iu)
    || remainder.match(/^(?:to\s+)?(.+?)\s*(?::|\s+(?:saying|that)\s+)(.+)$/iu);

  if (quotedName) {
    recipient = (quotedName[1] || quotedName[2] || quotedName[3] || quotedName[4]).trim();
    message = quotedName[5].trim();
  } else if (greeting && !/\b(?:saying|that)$/i.test(greeting[1]) && (/^to\s+/i.test(remainder) || target.split(/\s+/).length >= 3)) {
    if (!contactName) return { recognized: true, contactResolutionRequired: true, contactSearchCandidates: [greeting[1]] };
    if (greeting[1].toLocaleLowerCase() === contactName.toLocaleLowerCase()) {
      const resolved = matchingContactPrefix(remainder, contactName);
      if (resolved) ({ to: recipient, message } = resolved);
    }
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
    const firstWord = target.match(/^(\S+)\s+([\s\S]+)$/u);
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

function clarificationKey(sessionId, chatScope) {
  return JSON.stringify([sessionId, chatScope || sessionId]);
}

function clearWhatsAppClarification(sessionId, chatScope) {
  pendingContactClarifications.delete(clarificationKey(sessionId, chatScope));
}

function whatsappSignInRequired(error) {
  if (!/^WhatsApp Web is signed out\b/i.test(error?.message || "")) return null;
  logStructuredEvent("whatsapp.contact_lookup", { status: "failed", code: "WHATSAPP_SIGNED_OUT" });
  return {
    recognized: true,
    error: "WhatsApp Web is signed out. Link your phone in the existing WhatsApp tab, then retry. No message was sent.",
  };
}

async function resolveWhatsAppMessageRequest(instruction, sessionId, chatScope = null) {
  prunePendingClarifications();
  const key = clarificationKey(sessionId, chatScope);
  const pendingClarification = sessionId ? pendingContactClarifications.get(key) : null;
  if (pendingClarification) {
    if (/^(?:cancel(?: (?:it|that|the message))?|stop|no|never\s*mind|forget it|(?:do not|don['’]t) send(?: it)?)[.!?]*$/i.test(normalizeDeviceRequest(instruction).trim())) {
      pendingContactClarifications.delete(key);
      return { recognized: true, error: "I cancelled the pending WhatsApp request. Nothing was sent." };
    }
    const phone = phoneNumberFromClarification(instruction);
    if (phone) {
      pendingContactClarifications.delete(key);
      return {
        recognized: true,
        to: pendingClarification.to,
        number: phone,
        message: pendingClarification.message,
      };
    }
    if (looksLikeUnqualifiedPhone(instruction)) {
      return {
        recognized: true,
        error: "Please include the complete phone number with its country code. Ten-digit Indian mobiles starting with 6–9 can be sent without +91. I’m still holding the original message; nothing was sent.",
      };
    }

    const clarifiedName = contactNameFromClarification(instruction);
    if (clarifiedName) {
      if (!sessionId || !browserBridge.isConnected(sessionId)) {
        return {
          recognized: true,
          error: "The WhatsApp Companion disconnected before I could match that contact. Reconnect it and reply with the exact contact name or phone number. I kept the message briefly; nothing was sent.",
        };
      }
      try {
        const result = await browserBridge.sendCommand(sessionId, "resolve_whatsapp_contact", { candidates: [clarifiedName] });
        if (pendingContactClarifications.get(key) !== pendingClarification || pendingClarification.expiresAt <= Date.now()) {
          return { recognized: true, error: "That WhatsApp request is no longer active. Nothing was sent." };
        }
        if (result?.contact && !result.ambiguous) {
          pendingContactClarifications.delete(key);
          return { recognized: true, to: result.contact, message: pendingClarification.message };
        }
        const names = [...new Set(Array.isArray(result?.matches) ? result.matches : [])];
        if (result?.ambiguous) {
          return {
            recognized: true,
            error: `That name still matches more than one WhatsApp contact${names.length ? ` (${names.slice(0, 4).join(", ")})` : ""}. Reply with the person's complete phone number and country code. Ten-digit Indian mobiles starting with 6–9 are also accepted. The message is still waiting for your choice; nothing was sent.`,
          };
        }
        return {
          recognized: true,
          error: `I couldn't find “${clarifiedName}” in the connected WhatsApp contacts. Reply with the exact displayed name or phone number. The message is still waiting for your choice; nothing was sent.`,
        };
      } catch (error) {
        const login = whatsappSignInRequired(error);
        if (login) return login;
        return {
          recognized: true,
          error: "I couldn't check that name in WhatsApp right now. Keep WhatsApp Web open and reply with the exact name or phone number again. Nothing was sent.",
        };
      }
    }
    pendingContactClarifications.delete(key);
  }

  const parsed = parseWhatsAppMessageRequest(instruction);
  if (parsed.recognized && parsed.to && parsed.message) {
    const number = phoneNumberFromClarification(parsed.to);
    if (number) return { ...parsed, number };
    if (looksLikeUnqualifiedPhone(parsed.to)) {
      return { recognized: true, error: "Include the full WhatsApp number with its country code. Ten-digit Indian mobiles starting with 6–9 can omit +91. Nothing was sent." };
    }
  }
  const hasDirectRecipientAndMessage = parsed.recognized && parsed.to && parsed.message && !parsed.number;
  if (!parsed.contactResolutionRequired && !hasDirectRecipientAndMessage) return parsed;

  if (!sessionId || !browserBridge.isConnected(sessionId)) {
    if (hasDirectRecipientAndMessage) return parsed;
    return {
      recognized: true,
      error: "I need the connected WhatsApp Companion to match a multi-word recipient against your contacts. Connect it, or say ‘to [contact name], message [text]’ with a comma or colon. No message was sent.",
    };
  }

  try {
    const result = await browserBridge.sendCommand(sessionId, "resolve_whatsapp_contact", {
      candidates: parsed.contactResolutionRequired ? parsed.contactSearchCandidates : [parsed.to],
    });
    if (result?.available === false) {
      return {
        recognized: true,
        error: "I couldn't access your WhatsApp contacts because no WhatsApp Web tab is open in this browser. Open WhatsApp Web and keep the SIA Companion connected, then retry. No message was sent.",
      };
    }
    if (result?.ambiguous) {
      const matches = [...new Set(Array.isArray(result.matches) ? result.matches : [])].slice(0, 4);
      const matchedName = matches[0] || parsed.contactSearchCandidates?.at(-1) || "that name";
      const contextual = parsed.contactResolutionRequired
        ? parseWhatsAppMessageRequest(instruction, { contactName: matchedName })
        : parsed;
      if (sessionId && contextual.recognized && contextual.to && contextual.message && !contextual.error) {
        rememberContactClarification(key, { to: parsed.contactResolutionRequired ? matchedName : parsed.to, message: contextual.message });
        const sameDisplayedName = matches.length <= 1;
        return {
          recognized: true,
          error: sameDisplayedName
            ? `I found multiple WhatsApp contacts displayed as “${matchedName}”. Reply with the complete phone number and country code. Ten-digit Indian mobiles starting with 6–9 are also accepted. I’ll keep the message while you choose. No message was sent.`
            : `I found more than one WhatsApp contact matching that name (${matches.join(", ")}). Reply with the exact contact name or complete phone number and country code. Ten-digit Indian mobiles starting with 6–9 are also accepted. I’ll keep the message while you choose. No message was sent.`,
        };
      }
      const names = matches.join(", ");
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
        error: `I couldn't find “${parsed.contactResolutionRequired ? "that recipient" : parsed.to}” in your WhatsApp contacts. Check the displayed name, or tell me the exact contact. No message was sent.`,
      };
    }

    const resolved = parsed.contactResolutionRequired
      ? parseWhatsAppMessageRequest(instruction, { contactName: result.contact })
      : { ...parsed, to: result.contact };
    if (!resolved.recognized || resolved.error || resolved.contactResolutionRequired) {
      return {
        recognized: true,
        error: "I matched the contact but couldn't safely separate the message text. Please repeat it as ‘message [text] to [contact name]’ or put a colon after the recipient. No message was sent.",
      };
    }
    return resolved;
  } catch (error) {
    const login = whatsappSignInRequired(error);
    if (login) return login;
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

module.exports = { parseWhatsAppMessageRequest, resolveWhatsAppMessageRequest, clearWhatsAppClarification };
