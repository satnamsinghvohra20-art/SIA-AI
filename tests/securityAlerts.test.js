"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityAlerts, parseRecipients } = require("../server/securityAlerts");

test("recipient parsing accepts only valid unique international or Indian mobile numbers", () => {
  assert.deepEqual(parseRecipients("8421077613, +91 77109 16655; nope"), ["918421077613", "917710916655"]);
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
    recipients: "8421077613,+917710916655",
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
  assert.deepEqual(commands.map(item => item.params.number), ["918421077613", "917710916655"]);
  assert.ok(commands.every(item => item.params.message.includes("unsuccessful sign-in attempts")));
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "cooldown");
  assert.equal(logs.at(-1).fields.status, "sent");
  time += 15 * 60 * 1000 + 1;
  assert.equal((await alerts.failedSignIn(req, unauthorized)).reason, "below_threshold");
});

test("security alerts do not send when the browser companion is offline", async () => {
  const alerts = createSecurityAlerts({
    browserBridge: { isConnected: () => false, sendCommand: async () => { throw new Error("should not send"); } },
    getOwnerSessions: () => ["owner-tab"],
    recipients: "8421077613,+917710916655",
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
