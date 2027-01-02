"use strict";

const { toWaMeNumber } = require("./whatsappNumber");
const { logStructuredEvent } = require("./structuredLogger");

const WINDOW_MS = 15 * 60 * 1000;
const FAILURE_THRESHOLD = 3;
const MAX_TRACKED_SOURCES = 5000;

function parseRecipients(value) {
  return [...new Set(String(value || "").split(/[\s,;]+/).map(item => toWaMeNumber(item)).filter(Boolean))];
}

function createSecurityAlerts({
  browserBridge,
  getOwnerSessions = () => [],
  recipients = process.env.SIA_SECURITY_ALERT_NUMBERS,
  now = Date.now,
  log = logStructuredEvent,
} = {}) {
  const numbers = parseRecipients(recipients);
  const failures = new Map();
  const cooldowns = new Map();

  async function deliver(message, reason, excludeSessionId = null) {
    if (!numbers.length) {
      log("security.alert", { action: reason, status: "not_configured" });
      return { sent: 0, reason: "not_configured" };
    }
    let ownerSessions;
    try { ownerSessions = await getOwnerSessions(); }
    catch (error) {
      log("security.alert", { action: reason, status: "session_check_failed", code: error?.code || "OWNER_SESSION_CHECK_FAILED" });
      return { sent: 0, reason: "session_check_failed" };
    }
    const sessionId = [...new Set(ownerSessions || [])].find(id => id !== excludeSessionId && browserBridge?.isConnected(id));
    if (!sessionId) {
      log("security.alert", { action: reason, status: "companion_offline" });
      return { sent: 0, reason: "companion_offline" };
    }
    let sent = 0;
    for (const number of numbers) {
      try {
        const result = await browserBridge.sendCommand(sessionId, "send_whatsapp", {
          to: number,
          number,
          message,
        });
        if (result?.sent && result?.verified) sent++;
      } catch {
        // Never log recipient numbers or message contents. Continue to the
        // second owner-controlled destination if the first send fails.
      }
    }
    log("security.alert", { action: reason, status: sent === numbers.length ? "sent" : sent ? "partial" : "failed" });
    return { sent, total: numbers.length };
  }

  async function failedSignIn(req, error) {
    if (![401, 403].includes(error?.accountStatus)) return { sent: 0, reason: "not_security_failure" };
    const source = String(req?.ip || req?.socket?.remoteAddress || "unknown").slice(0, 128);
    const time = now();
    for (const [key, entry] of failures) if (time - entry.startedAt > WINDOW_MS) failures.delete(key);
    for (const [key, at] of cooldowns) if (time - at > WINDOW_MS) cooldowns.delete(key);
    if (failures.size >= MAX_TRACKED_SOURCES && !failures.has(source)) failures.delete(failures.keys().next().value);
    let entry = failures.get(source);
    if (!entry || time - entry.startedAt > WINDOW_MS) {
      entry = { startedAt: time, count: 0 };
      failures.set(source, entry);
    }
    entry.count++;
    if (entry.count < FAILURE_THRESHOLD) return { sent: 0, reason: "below_threshold" };
    if (cooldowns.has(source) && time - cooldowns.get(source) < WINDOW_MS) return { sent: 0, reason: "cooldown" };
    cooldowns.set(source, time);
    return deliver("SIA security alert: several unsuccessful sign-in attempts were rejected. If this was not you, review active SIA sessions and secure your Google account.", "repeated_sign_in_failures");
  }

  async function successfulSignIn(req) {
    const sessionId = req?.sessionId;
    if (!sessionId) return { sent: 0, reason: "no_session" };
    const key = "success/" + sessionId;
    const time = now();
    for (const [item, at] of cooldowns) if (time - at > WINDOW_MS) cooldowns.delete(item);
    if (cooldowns.has(key) && time - cooldowns.get(key) < WINDOW_MS) return { sent: 0, reason: "cooldown" };
    cooldowns.set(key, time);
    return deliver("SIA security alert: a new Google sign-in to your SIA account was accepted. If this was not you, revoke active SIA sessions and secure your Google account.", "accepted_sign_in", sessionId);
  }

  return { failedSignIn, successfulSignIn, parseRecipients: () => [...numbers] };
}

module.exports = { createSecurityAlerts, parseRecipients, FAILURE_THRESHOLD, WINDOW_MS };
