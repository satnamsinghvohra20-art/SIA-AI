const browserBridge = require("../browserBridge");
const mobileBridge = require("../mobileBridge");
const mobile = require("./mobile");
const { tapLabel, sleep, hasVisibleNonEditableText } = require("./mobileUiHelpers");
const screenReader = require("./screenReader");

function normalizePhoneText(value) {
  return String(value || "").normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
}

function isPhoneLike(value) {
  return /^\+?[\d\s().-]+$/.test(normalizePhoneText(value));
}

function toWaMeNumber(to) {
  const raw = normalizePhoneText(to);
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits.length >= 7 && digits.length <= 15 ? digits : null;
  if (digits.startsWith("00") && digits.length >= 9 && digits.length <= 17) digits = digits.slice(2);
  else if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
  else if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) digits = `91${digits.slice(1)}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

async function sendOnAndroid({ to, message, number }, context) {
  if (number) {
    const url = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
    await mobile.openUrl({ url }, context);
  } else {
    await mobile.openApp({ app: "WhatsApp" }, context);
    await tapLabel(context, ["Search", "Search or start new chat"], { attempts: 8, intervalMs: 700 });
    await mobile.typeText({ text: to }, context);
    await tapLabel(context, [to], { attempts: 12, intervalMs: 700 });
    await tapLabel(context, ["Message", "Type a message"], { attempts: 8, intervalMs: 700 });
    await mobile.typeText({ text: message }, context);
  }

  await tapLabel(context, ["Send"], { attempts: 12, intervalMs: 700 });
  await sleep(900);
  const { screen = "" } = await mobile.readScreen({}, context);
  if (!hasVisibleNonEditableText(screen, message)) {
    throw new Error("The phone did not show the message outside the composer after tapping Send. It may or may not have sent; check the chat before retrying to avoid a duplicate.");
  }
  return { to, message, status: "sent", verified: true, method: "Android WhatsApp" };
}

async function sendWhatsappMessage({ to, message, number: requestedNumber }, context = {}) {
  if (!String(message || "").trim()) throw new Error("Message text is required.");
  const recipient = String(to || "").trim();
  if (!recipient) throw new Error("A WhatsApp contact name or phone number is required.");
  const numberInput = requestedNumber || recipient;
  const number = toWaMeNumber(numberInput);
  if ((requestedNumber && !number) || (isPhoneLike(numberInput) && !number)) {
    throw new Error("Use a complete WhatsApp phone number with its country code. Ten-digit Indian mobile numbers starting with 6–9 can be entered without +91. Nothing was sent.");
  }

  // Prefer the signed-in WhatsApp Web session. The Edge companion reuses an
  // existing WhatsApp tab, or an already-open tab if WhatsApp is not open.
  if (context.sessionId && browserBridge.isConnected(context.sessionId)) {
    const result = await browserBridge.sendCommand(context.sessionId, "send_whatsapp", {
      to: recipient,
      message,
      ...(number ? { number } : {}),
    });
    if (result?.sent !== true || result?.verified !== true) {
      throw new Error("The browser companion could not verify the WhatsApp message as sent. Check the chat before retrying to avoid a duplicate.");
    }
    return {
      to: recipient,
      message,
      status: "sent",
      verified: true,
      method: result.reusedTab ? "Existing WhatsApp Web tab" : "WhatsApp Web",
      reusedTab: Boolean(result.reusedTab),
    };
  }

  // Android is the fallback when the phone companion is paired to this SIA session.
  if (context.sessionId && mobileBridge.isDeviceConnected(context.sessionId)) {
    return sendOnAndroid({ to: recipient, message, number }, context);
  }

  throw new Error(
    "SIA could not send the WhatsApp message because no companion is connected to this chat. " +
    "Open SIA in Edge with SIA Edge Companion enabled, or pair the Android companion to this SIA session."
  );
}

async function readWhatsappMessages({ question = "Read recent WhatsApp messages and chats" } = {}, context = {}) {
  return screenReader.readScreenMessages({
    targetApp: "whatsapp",
    question: question || "Read recent WhatsApp chat messages, sender names, and contents.",
  }, context);
}

module.exports = { sendWhatsappMessage, readWhatsappMessages };

