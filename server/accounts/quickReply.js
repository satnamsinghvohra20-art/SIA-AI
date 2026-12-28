"use strict";

// Only handle self-contained questions that have an exact answer here.
// Partial matches, requests for explanations and follow-ups use normal chat.
function isGreeting(input) {
  return /^(?:hi|hey|hello|namaste|नमस्ते)(?:[ ,]+sia)?[.!?]*$/i.test(input.trim());
}

function quickReply(input, timeZone, now = new Date(), continuing = false) {
  const text = input.trim().replace(/[.!?]+$/, "").trim();
  if (isGreeting(text)) {
    if (continuing) return "I’m here. What would you like to do next?";
    return "Hi, I’m Sia! What would you like to work on?";
  }
  if (/^(?:who are you|what can you do|help)$/i.test(text)) {
    return "I’m Sia. I can help you write, plan and answer questions here. Basic calculations and time checks work even when free AI replies are unavailable.";
  }
  if (/^(?:time|date|current (?:time|date)|what time is it|what(?:'s| is) (?:the time|today's date)|what day is it)$/i.test(text)) {
    const clock = /\btime\b/i.test(text);
    const format = zone => new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, ...(clock ? { timeStyle:"short" } : { dateStyle:"full" }),
    }).format(now) + " (" + zone + ")";
    if (typeof timeZone === "string" && /^[a-zA-Z_/-]{1,64}$/.test(timeZone)) {
      try { return format(timeZone); } catch { /* Name unavailable in this runtime. */ }
    }
    return format("UTC");
  }
  const pair = text.match(/^(?:(?:what is|what's|calculate|compute)\s+)?(-?\d{1,12})\s*(\+|-|×|x|\*|÷|\/|\bplus\b|\bminus\b|\btimes\b|\bmultiplied by\b|\bdivided by\b)\s*(-?\d{1,12})$/i);
  if (!pair) return null;
  const a = BigInt(pair[1]), b = BigInt(pair[3]);
  switch (pair[2].toLowerCase()) {
    case "+": case "plus": return String(a + b);
    case "-": case "minus": return String(a - b);
    case "x": case "×": case "*": case "times": case "multiplied by": return String(a * b);
    default:
      if (b === 0n) return "Division by zero is undefined.";
      return a % b === 0n ? String(a / b) : "Approximately " + (Number(a) / Number(b)).toPrecision(10);
  }
}

module.exports = { quickReply, isGreeting };
