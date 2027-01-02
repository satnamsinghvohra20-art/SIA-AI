"use strict";

const net = require("node:net");
const { toWaMeNumber } = require("./whatsappNumber");
const { logStructuredEvent } = require("./structuredLogger");

const LOCATION_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_LOCATION_CACHE_ENTRIES = 500;

function normalizePublicIp(value) {
  let ip = String(value || "").trim().toLowerCase();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (net.isIP(ip) === 4) {
    const octets = ip.split(".").map(Number);
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 192 && b === 0 && c === 0) ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 192 && b === 88 && c === 99) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)) return null;
    return ip;
  }
  if (net.isIP(ip) !== 6) return null;
  // Only global unicast IPv6 addresses (2000::/3) leave this service.
  const firstHextet = Number.parseInt(ip.split(":")[0] || "0", 16);
  if (!Number.isFinite(firstHextet) || firstHextet < 0x2000 || firstHextet > 0x3fff ||
      ip.startsWith("2001:db8:")) return null;
  return ip;
}

function createIpLocationLookup({ fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = 1800 } = {}) {
  const cache = new Map();
  return async function lookupIpLocation(value) {
    const ip = normalizePublicIp(value);
    if (!ip || typeof fetchImpl !== "function") return "Unavailable";
    const time = now();
    const cached = cache.get(ip);
    if (cached && cached.until > time) return cached.location;
    cache.delete(ip);
    if (cache.size >= MAX_LOCATION_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    timeout.unref?.();
    try {
      const url = `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country,region,city`;
      const response = await fetchImpl(url, { signal: controller.signal, headers: { Accept: "application/json" } });
      if (!response.ok) return "Unavailable";
      const payload = await response.json();
      if (payload?.success !== true) return "Unavailable";
      const parts = [payload.city, payload.region, payload.country]
        .filter(value => typeof value === "string")
        .map(value => value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80))
        .filter(Boolean);
      const location = parts.length ? `${[...new Set(parts)].join(", ")} (IP estimate; may be inaccurate)` : "Unavailable";
      cache.set(ip, { location, until: time + LOCATION_CACHE_TTL_MS });
      return location;
    } catch {
      return "Unavailable";
    } finally {
      clearTimeout(timeout);
    }
  };
}

function verifiedEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 320 && /^[^\s@<>]+@[^\s@<>]+$/.test(email) ? email : "Unavailable";
}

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

function createTelegramClient({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const botToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || "").trim();
  const configured = /^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken) && /^-?\d+$/.test(chatId) &&
    typeof fetchImpl === "function";

  async function sendMessage(text) {
    if (!configured) return { accepted: false, reason: "not_configured" };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    timeout.unref?.();
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4096), disable_web_page_preview: true }),
        signal: controller.signal,
      });
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (!response.ok || payload?.ok !== true || !Number.isSafeInteger(payload?.result?.message_id)) {
        const providerCode = Number.isSafeInteger(payload?.error_code) ? payload.error_code : null;
        return { accepted: false, reason: response.ok ? "unconfirmed_response" : "provider_rejected", providerCode };
      }
      return { accepted: true };
    } catch (error) {
      return { accepted: false, reason: error?.name === "AbortError" ? "timeout" : "network_error" };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { isConfigured: () => configured, sendMessage };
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
  telegramClient = createTelegramClient(),
  locationLookup = createIpLocationLookup({ now }),
} = {}) {
  const numbers = parseRecipients(recipients);
  const failures = new Map();
  const cooldowns = new Map();

  async function deliver(message, reason, excludeSessionId = null, templateParameter = message) {
    const telegramConfigured = telegramClient?.isConfigured?.() === true;
    let telegramResult = null;
    if (telegramConfigured) {
      try { telegramResult = await telegramClient.sendMessage(message); }
      catch { telegramResult = { accepted: false, reason: "send_error" }; }
    }
    const telegramAccepted = telegramResult?.accepted === true;
    if (!numbers.length && !telegramConfigured) {
      log("security.alert", { action: reason, status: "not_configured" });
      return { sent: 0, reason: "not_configured" };
    }
    if (!numbers.length) {
      const status = telegramAccepted ? "accepted" : "failed";
      log("security.alert", {
        action: reason,
        status,
        telegram: status,
        code: telegramAccepted ? undefined : `TELEGRAM_${String(telegramResult?.providerCode || telegramResult?.reason || "send_error").toUpperCase()}`,
      });
      return { sent: telegramAccepted ? 1 : 0, total: 1, provider: "telegram", ...(telegramConfigured ? { telegram: { accepted: telegramAccepted } } : {}) };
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
        ...(telegramConfigured ? { telegram: telegramAccepted ? "accepted" : "failed" } : {}),
      });
      return {
        sent: accepted,
        total: numbers.length,
        provider: "meta_cloud",
        ...(telegramConfigured ? { telegram: { accepted: telegramAccepted } } : {}),
      };
    }
    let ownerSessions;
    try { ownerSessions = await getOwnerSessions(); }
    catch (error) {
      log("security.alert", {
        action: reason,
        status: "session_check_failed",
        code: error?.code || "OWNER_SESSION_CHECK_FAILED",
        ...(telegramConfigured ? { telegram: telegramAccepted ? "accepted" : "failed" } : {}),
      });
      return { sent: 0, reason: "session_check_failed", ...(telegramConfigured ? { telegram: { accepted: telegramAccepted } } : {}) };
    }
    const sessionId = [...new Set(ownerSessions || [])].find(id => id !== excludeSessionId && browserBridge?.isConnected(id));
    if (!sessionId) {
      log("security.alert", {
        action: reason,
        status: "companion_offline",
        ...(telegramConfigured ? { telegram: telegramAccepted ? "accepted" : "failed" } : {}),
      });
      return { sent: 0, reason: "companion_offline", ...(telegramConfigured ? { telegram: { accepted: telegramAccepted } } : {}) };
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
    log("security.alert", {
      action: reason,
      status: sent === numbers.length ? "sent" : sent ? "partial" : "failed",
      ...(telegramConfigured ? { telegram: telegramAccepted ? "accepted" : "failed" } : {}),
    });
    return { sent, total: numbers.length, ...(telegramConfigured ? { telegram: { accepted: telegramAccepted } } : {}) };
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
    let location = "Unavailable";
    try { location = await locationLookup(req?.ip); } catch {}
    return deliver(
      `SIA security alert: several unsuccessful sign-in attempts were rejected. Email: not verified. Approximate location: ${location}. If this was not you, secure your Google account.`,
      "repeated_sign_in_failures",
      null,
      `Several unsuccessful sign-in attempts were rejected; email not verified; approximate location: ${location}`,
    );
  }

  async function successfulSignIn(req, email) {
    const sessionId = req?.sessionId;
    if (!sessionId) return { sent: 0, reason: "no_session" };
    const key = "success/" + sessionId;
    const time = now();
    for (const [item, at] of cooldowns) if (time - at > WINDOW_MS) cooldowns.delete(item);
    if (cooldowns.has(key) && time - cooldowns.get(key) < WINDOW_MS) return { sent: 0, reason: "cooldown" };
    cooldowns.set(key, time);
    let location = "Unavailable";
    try { location = await locationLookup(req?.ip); } catch {}
    const accountEmail = verifiedEmail(email);
    return deliver(
      `SIA security alert: a new Google sign-in was accepted. Email: ${accountEmail}. Approximate location: ${location}. If this was not you, revoke active SIA sessions and secure your Google account.`,
      "accepted_sign_in",
      sessionId,
      `Google sign-in accepted; email: ${accountEmail}; approximate location: ${location}`,
    );
  }

  return { failedSignIn, successfulSignIn, parseRecipients: () => [...numbers] };
}

module.exports = { createSecurityAlerts, createMetaWhatsAppClient, createTelegramClient, createIpLocationLookup, normalizePublicIp, parseRecipients, FAILURE_THRESHOLD, WINDOW_MS };
