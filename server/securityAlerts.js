"use strict";

const { toWaMeNumber } = require("./whatsappNumber");
const { logStructuredEvent } = require("./structuredLogger");

function createMetaWhatsAppClient({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  const accessToken = String(env.META_ACCESS_TOKEN || "").trim();
  const templateName = String(env.SIA_SECURITY_ALERT_TEMPLATE || "").trim();
  const templateLanguage = String(env.SIA_SECURITY_ALERT_TEMPLATE_LANGUAGE || "en_US").trim();
  const configured = /^\d{5,30}$/.test(phoneNumberId) && Boolean(accessToken) &&
    /^[a-z0-9_]{1,512}$/.test(templateName) && /^[a-z]{2,3}_[A-Z]{2}$/.test(templateLanguage) &&
    typeof fetchImpl === "function";
  const version = /^v\d+\.\d+$/.test(String(env.META_GRAPH_VERSION || ""))
    ? String(env.META_GRAPH_VERSION) : "v27.0";

  async function sendTemplate(to, message) {
    if (!configured) return { accepted: false, reason: "not_configured" };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    timeout.unref?.();
    try {
      const response = await fetchImpl(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: templateName,
            language: { code: templateLanguage },
            components: [{ type: "body", parameters: [{ type: "text", text: message }] }],
          },
        }),
        signal: controller.signal,
      });
      let payload = null;
      try { payload = await response.json(); } catch {}
      const messageId = payload?.messages?.[0]?.id;
      if (!response.ok || typeof messageId !== "string" || !messageId) {
        const providerCode = Number.isSafeInteger(payload?.error?.code) ? payload.error.code : null;
        return { accepted: false, reason: response.ok ? "unconfirmed_response" : "provider_rejected", providerCode };
      }
      return { accepted: true };
    } catch (error) {
      return { accepted: false, reason: error?.name === "AbortError" ? "timeout" : "network_error" };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { isConfigured: () => configured, sendTemplate };
}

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
  metaClient = createMetaWhatsAppClient(),
} = {}) {
  const numbers = parseRecipients(recipients);
  const failures = new Map();
  const cooldowns = new Map();

  async function deliver(message, reason, excludeSessionId = null, templateParameter = message) {
    if (!numbers.length) {
      log("security.alert", { action: reason, status: "not_configured" });
      return { sent: 0, reason: "not_configured" };
    }
    if (metaClient?.isConfigured?.()) {
      let accepted = 0;
      let failureCode = null;
      for (const number of numbers) {
        try {
          const result = await metaClient.sendTemplate(number, templateParameter);
          if (result?.accepted === true) accepted++;
          else if (!failureCode && Number.isSafeInteger(result?.providerCode)) failureCode = `META_${result.providerCode}`;
          else if (!failureCode && typeof result?.reason === "string") failureCode = `META_${result.reason.toUpperCase()}`;
        } catch {
          // Keep provider errors and credentials out of application logs.
          if (!failureCode) failureCode = "META_SEND_ERROR";
        }
      }
      log("security.alert", {
        action: reason,
        status: accepted === numbers.length ? "accepted" : accepted ? "partial" : "failed",
        code: accepted === numbers.length ? undefined : failureCode,
      });
      return { sent: accepted, total: numbers.length, provider: "meta_cloud" };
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
    return deliver(
      "SIA security alert: several unsuccessful sign-in attempts were rejected. If this was not you, review active SIA sessions and secure your Google account.",
      "repeated_sign_in_failures",
      null,
      "Several unsuccessful sign-in attempts were rejected",
    );
  }

  async function successfulSignIn(req) {
    const sessionId = req?.sessionId;
    if (!sessionId) return { sent: 0, reason: "no_session" };
    const key = "success/" + sessionId;
    const time = now();
    for (const [item, at] of cooldowns) if (time - at > WINDOW_MS) cooldowns.delete(item);
    if (cooldowns.has(key) && time - cooldowns.get(key) < WINDOW_MS) return { sent: 0, reason: "cooldown" };
    cooldowns.set(key, time);
    return deliver(
      "SIA security alert: a new Google sign-in to your SIA account was accepted. If this was not you, revoke active SIA sessions and secure your Google account.",
      "accepted_sign_in",
      sessionId,
      "A new Google sign-in was accepted",
    );
  }

  return { failedSignIn, successfulSignIn, parseRecipients: () => [...numbers] };
}

module.exports = { createSecurityAlerts, createMetaWhatsAppClient, parseRecipients, FAILURE_THRESHOLD, WINDOW_MS };
