"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityAlerts, createMetaWhatsAppClient, createTelegramClient, createIpLocationLookup, normalizePublicIp, parseRecipients } = require("../server/securityAlerts");

test("recipient parsing accepts only valid unique international or Indian mobile numbers", () => {
  assert.deepEqual(parseRecipients("+14155550101, +14155550102; nope"), ["14155550101", "14155550102"]);
});

test("IP location lookup only sends public IPs and returns coarse place names", async () => {
  const requests = [];
  const lookup = createIpLocationLookup({
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({ success: true, city: "New Delhi", region: "Delhi", country: "India", latitude: 28.6 }) };
    },
  });
  assert.equal(normalizePublicIp("10.0.0.4"), null);
  assert.equal(await lookup("10.0.0.4"), "Unavailable");
  assert.equal(requests.length, 0);
  assert.equal(await lookup("8.8.8.8"), "New Delhi, Delhi, India (IP estimate; may be inaccurate)");
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /^https:\/\/ipwho\.is\/8\.8\.8\.8\?fields=success,country,region,city$/);
  assert.equal(requests[0].options.headers.Accept, "application/json");
});

test("accepted sign-in alert includes only the verified email and coarse IP location", async () => {
  const messages = [];
  const alerts = createSecurityAlerts({
    recipients: "",
    metaClient: { isConfigured: () => false },
    telegramClient: { isConfigured: () => true, async sendMessage(message) { messages.push(message); return { accepted: true }; } },
    locationLookup: async ip => ip === "8.8.8.8" ? "New Delhi, Delhi, India (IP estimate; may be inaccurate)" : "Unavailable",
    now: () => 1_000_000,
    log: () => {},
  });
  await alerts.successfulSignIn({ sessionId: "owner-session", ip: "8.8.8.8" }, "Satnam@Example.com");
  assert.match(messages[0], /Email: satnam@example\.com/);
  assert.match(messages[0], /New Delhi, Delhi, India \(IP estimate; may be inaccurate\)/);
  assert.doesNotMatch(messages[0], /8\.8\.8\.8|28\.6/);
});

test("repeated failed Google sign-ins alert both configured numbers through one connected owner companion", async () => {
  const commands = [];
  const logs = [];
  let time = 1_000_000;
  const bridge = {
    isConnected: id => id === "owner-tab",
    async sendCommand(sessionId, type, params) {
      commands.push({ sessionId, type, params });
      return { sent: true, verified: true };
    },
  };
  const alerts = createSecurityAlerts({
    browserBridge: bridge,
    getOwnerSessions: () => ["other-tab", "owner-tab"],
    recipients: "+14155550101,+14155550102",
    now: () => time,
    log: (event, fields) => logs.push({ event, fields }),
  });
  const req = { ip: "203.0.113.4" };
  const unauthorized = Object.assign(new Error("denied"), { accountStatus: 403 });
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "below_threshold");
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "below_threshold");
  const result = await alerts.failedSignIn(req, unauthorized);
  assert.equal(result.sent, 2);
  assert.equal(commands.length, 2);
  assert.ok(commands.every(item => item.sessionId === "owner-tab" && item.type === "send_whatsapp"));
  assert.deepEqual(commands.map(item => item.params.number), ["14155550101", "14155550102"]);
  assert.ok(commands.every(item => item.params.message.includes("unsuccessful sign-in attempts")));
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "cooldown");
  assert.equal(logs.at(-1).fields.status, "sent");
  time += 15 * 60 * 1000 + 1;
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "below_threshold");
});

test("accepted sign-in notifies an already connected owner device, never the newly signed-in device", async () => {
  const commands = [];
  const alerts = createSecurityAlerts({
    browserBridge: {
      isConnected: () => true,
      async sendCommand(sessionId, type, params) {
        commands.push({ sessionId, type, params });
        return { sent: true, verified: true };
      },
    },
    getOwnerSessions: () => ["existing-owner-tab", "new-tab"],
    recipients: "+14155550101,+14155550102",
    now: () => 2_000_000,
    locationLookup: async () => "Auckland, New Zealand (IP estimate; may be inaccurate)",
    log: () => {},
  });
  const result = await alerts.successfulSignIn({ sessionId: "new-tab", ip: "8.8.8.8" }, "owner@example.com");
  assert.equal(result.sent, 2);
  assert.ok(commands.every(item => item.sessionId === "existing-owner-tab"));
  assert.ok(commands.every(item => item.params.message.includes("new Google sign-in")));
  assert.ok(commands.every(item => item.params.message.includes("owner@example.com")));
  assert.ok(commands.every(item => item.params.message.includes("Auckland, New Zealand")));
});

test("security alerts do not send when the browser companion is offline", async () => {
  const alerts = createSecurityAlerts({
    browserBridge: { isConnected: () => false, sendCommand: async () => { throw new Error("should not send"); } },
    getOwnerSessions: () => ["owner-tab"],
    recipients: "+14155550101,+14155550102",
    now: () => 10_000,
    log: () => {},
  });
  const req = { ip: "203.0.113.5" };
  const unauthorized = Object.assign(new Error("denied"), { accountStatus: 401 });
  await alerts.failedSignIn(req, unauthorized);
  await alerts.failedSignIn(req, unauthorized);
  const result = await alerts.failedSignIn(req, unauthorized);
  assert.deepEqual(result, { sent: 0, reason: "companion_offline" });
});

test("security alert delivery fails closed when no valid recipients are configured", async () => {
  const commands = [];
  const alerts = createSecurityAlerts({
    browserBridge: { isConnected: () => true, sendCommand: async (...args) => commands.push(args) },
    getOwnerSessions: () => ["owner-tab"],
    recipients: "not-a-number",
    now: () => 10_000,
    log: () => {},
  });
  const unauthorized = Object.assign(new Error("denied"), { accountStatus: 403 });
  const req = { ip: "203.0.113.6" };
  await alerts.failedSignIn(req, unauthorized);
  await alerts.failedSignIn(req, unauthorized);
  const result = await alerts.failedSignIn(req, unauthorized);
  assert.deepEqual(result, { sent: 0, reason: "not_configured" });
  assert.equal(commands.length, 0);
});


test("Meta Cloud sends an approved utility template without exposing provider errors", async () => {
  let request;
  const client = createMetaWhatsAppClient({
    env: {
      WHATSAPP_PHONE_NUMBER_ID: "123456789012345",
      META_ACCESS_TOKEN: "unit-test-secret",
      META_GRAPH_VERSION: "v27.0",
      SIA_SECURITY_ALERT_TEMPLATE: "sia_security_alert",
      SIA_SECURITY_ALERT_TEMPLATE_LANGUAGE: "en_US",
    },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ messages: [{ id: "wamid.test" }] }) };
    },
  });
  assert.equal(client.isConfigured(), true);
  assert.deepEqual(await client.sendTemplate("14155550101", "SIA security alert."), { accepted: true });
  assert.equal(request.url, "https://graph.facebook.com/v27.0/123456789012345/messages");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer unit-test-secret");
  const body = JSON.parse(request.options.body);
  assert.equal(body.to, "14155550101");
  assert.equal(body.type, "template");
  assert.equal(body.template.name, "sia_security_alert");
  assert.equal(body.template.components[0].parameters[0].text, "SIA security alert.");
});

test("Meta Cloud failures return a safe status and never include the access token or provider body", async () => {
  const client = createMetaWhatsAppClient({
    env: {
      WHATSAPP_PHONE_NUMBER_ID: "123456789012345",
      META_ACCESS_TOKEN: "do-not-return-this-token",
      SIA_SECURITY_ALERT_TEMPLATE: "sia_security_alert",
    },
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 190, message: "do-not-return-this-provider-detail" } }) }),
  });
  const result = await client.sendTemplate("14155550101", "alert");
  assert.deepEqual(result, { accepted: false, reason: "provider_rejected", providerCode: 190 });
  assert.doesNotMatch(JSON.stringify(result), /do-not-return-this/);
});

test("Meta alert failures log only the provider's numeric error code", async () => {
  const logs = [];
  const alerts = createSecurityAlerts({
    metaClient: {
      isConfigured: () => true,
      async sendTemplate() { return { accepted: false, reason: "provider_rejected", providerCode: 132001 }; },
    },
    recipients: "+14155550101",
    log: (event, fields) => logs.push({ event, fields }),
  });
  const denied = Object.assign(new Error("denied"), { accountStatus: 401 });
  await alerts.failedSignIn({ ip: "203.0.113.10" }, denied);
  await alerts.failedSignIn({ ip: "203.0.113.10" }, denied);
  await alerts.failedSignIn({ ip: "203.0.113.10" }, denied);
  assert.deepEqual(logs.at(-1), {
    event: "security.alert",
    fields: { action: "repeated_sign_in_failures", status: "failed", code: "META_132001" },
  });
});

test("security alerts prefer configured Meta Cloud delivery and report API acceptance, not delivery", async () => {
  const calls = [];
  let time = 3_000_000;
  const alerts = createSecurityAlerts({
    metaClient: {
      isConfigured: () => true,
      async sendTemplate(to, message) { calls.push({ to, message }); return { accepted: true }; },
    },
    browserBridge: { isConnected: () => { throw new Error("browser path must not be used"); } },
    getOwnerSessions: () => { throw new Error("browser path must not be used"); },
    recipients: "+14155550101,+14155550102",
    now: () => time,
    log: () => {},
  });
  const req = { ip: "203.0.113.9" };
  const denied = Object.assign(new Error("denied"), { accountStatus: 401 });
  await alerts.failedSignIn(req, denied);
  await alerts.failedSignIn(req, denied);
  const result = await alerts.failedSignIn(req, denied);
  assert.deepEqual(result, { sent: 2, total: 2, provider: "meta_cloud" });
  assert.deepEqual(calls.map(item => item.to), ["14155550101", "14155550102"]);
  assert.deepEqual(calls.map(item => item.message), [
    "Several unsuccessful sign-in attempts were rejected; email not verified; approximate location: Unavailable",
    "Several unsuccessful sign-in attempts were rejected; email not verified; approximate location: Unavailable",
  ]);
  time += 15 * 60 * 1000 + 1;
});

test("Telegram security alerts send only to the configured chat and confirm API acceptance", async () => {
  let request;
  const client = createTelegramClient({
    env: { TELEGRAM_BOT_TOKEN: "1234567890:abcdefghijklmnopqrstuvwxyz_123456", TELEGRAM_CHAT_ID: "8648862366" },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ ok: true, result: { message_id: 42 } }) };
    },
  });
  assert.equal(client.isConfigured(), true);
  assert.deepEqual(await client.sendMessage("SIA security alert: a sign-in was rejected."), { accepted: true });
  assert.match(request.url, /^https:\/\/api\.telegram\.org\/bot1234567890:/);
  assert.equal(request.options.method, "POST");
  const body = JSON.parse(request.options.body);
  assert.equal(body.chat_id, "8648862366");
  assert.equal(body.text, "SIA security alert: a sign-in was rejected.");
});

test("Telegram-only security alerts work without WhatsApp recipients", async () => {
  const messages = [];
  const logs = [];
  const alerts = createSecurityAlerts({
    recipients: "",
    telegramClient: {
      isConfigured: () => true,
      async sendMessage(message) { messages.push(message); return { accepted: true }; },
    },
    metaClient: { isConfigured: () => false },
    log: (event, fields) => logs.push({ event, fields }),
  });
  const denied = Object.assign(new Error("denied"), { accountStatus: 401 });
  await alerts.failedSignIn({ ip: "203.0.113.21" }, denied);
  await alerts.failedSignIn({ ip: "203.0.113.21" }, denied);
  const result = await alerts.failedSignIn({ ip: "203.0.113.21" }, denied);
  assert.equal(result.sent, 1);
  assert.equal(result.provider, "telegram");
  assert.deepEqual(result.telegram, { accepted: true });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /unsuccessful sign-in attempts/);
  assert.equal(logs.at(-1).fields.telegram, "accepted");
});

test("Telegram provider errors are reduced to safe status codes", async () => {
  const client = createTelegramClient({
    env: { TELEGRAM_BOT_TOKEN: "1234567890:abcdefghijklmnopqrstuvwxyz_123456", TELEGRAM_CHAT_ID: "8648862366" },
    fetchImpl: async () => ({ ok: false, json: async () => ({ error_code: 401, description: "private provider detail" }) }),
  });
  const result = await client.sendMessage("test");
  assert.deepEqual(result, { accepted: false, reason: "provider_rejected", providerCode: 401 });
  assert.doesNotMatch(JSON.stringify(result), /private provider detail|abcdefghijklmnopqrstuvwxyz/);
});
