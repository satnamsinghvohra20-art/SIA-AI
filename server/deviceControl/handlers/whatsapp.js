const browserBridge = require("../browserBridge");
const mobileBridge = require("../mobileBridge");
const mobile = require("./mobile");
const { tapLabel, sleep, parseScreen } = require("./mobileUiHelpers");
const screenReader = require("./screenReader");

const { isPhoneLike, toWaMeNumber } = require("../../whatsappNumber");

async function sendOnAndroid({ to, message, number }, context) {
  if (number) {
    const url = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
    await mobile.openUrl({ url }, context);
  } else {
    await mobile.openApp({ app: "WhatsApp" }, context);
    await tapLabel(context, ["Search", "Search or start new chat"], { attempts: 8, intervalMs: 700 });
    await mobile.typeText({ text: to }, context);
    await tapLabel(context, [to], { attempts: 12, intervalMs: 700, exact: true });
    await tapLabel(context, ["Message", "Type a message"], { attempts: 8, intervalMs: 700 });
    await mobile.typeText({ text: message }, context);
  }

  // A visible copy could be from an earlier follow-up. Require the exact
  // draft at tap time and an additional visible copy after the draft clears.
  const expected = message.trim().replace(/\s+/g, " ");
  const matches = screen => /^SIA_SCREEN_V2\r?\n/.test(screen)
    ? parseScreen(screen).filter(el => el.label.replace(/\s+/g, " ") === expected) : [];
  let previousCopies = null;
  await tapLabel(context, ["Send"], {
    attempts: 12, intervalMs: 700, exact: true,
    checkScreen(screen) {
      const found = matches(screen);
      if (found.filter(el => el.editable).length !== 1) {
        throw new Error("The WhatsApp draft did not match the complete message. SIA did not tap Send.");
      }
      previousCopies = found.filter(el => !el.editable).length;
    },
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(450);
    const { screen = "" } = await mobile.readScreen({}, context);
    const found = matches(screen);
    if (previousCopies !== null && found.length > previousCopies && !found.some(el => el.editable)) {
      return { to, message, status: "sent", verified: true, method: "Android WhatsApp" };
    }
  }
  throw new Error("The phone did not show a new copy of the message outside the composer after tapping Send. It may or may not have sent; check the chat before retrying to avoid a duplicate.");
}

async function sendWhatsappMessage({ to, message, number: requestedNumber }, context = {}) {
  if (!String(message || "").trim()) throw new Error("Message text is required.");
  const recipient = String(to || "").trim();
  if (!recipient) throw new Error("A WhatsApp contact name or phone number is required.");
  const numericTo = isPhoneLike(recipient);
  const destination = numericTo ? toWaMeNumber(recipient) : null;
  const number = requestedNumber ? toWaMeNumber(requestedNumber, { resolved: true }) : destination;
  if ((requestedNumber && !number) || (numericTo && !destination)) {
    throw new Error("Use a complete WhatsApp phone number with its country code. Ten-digit Indian mobile numbers starting with 6–9 can be entered without +91. Nothing was sent.");
  }
  if (destination && destination !== number) {
    throw new Error("The WhatsApp request contains two different phone numbers. Nothing was sent.");
  }

  // Prefer the signed-in WhatsApp Web session. The Edge companion reuses an
  // existing WhatsApp tab and opens a new one only when needed.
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

