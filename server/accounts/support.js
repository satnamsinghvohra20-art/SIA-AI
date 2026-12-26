"use strict";

const { randomUUID } = require("node:crypto");

const DURATION = 10 * 60_000;
const TOPICS = new Set(["connection", "sign-in", "replies", "history"]);
const fail = (accountStatus, message) => { throw Object.assign(new Error(message), { accountStatus }); };

// A member approves a single connection measurement. The session carries
// status only. There is no channel for commands, uploads or arbitrary messages.
function finish(item, reason, at) {
  item.reason = reason;
  item.endedAt = at;
  delete item.latencyMs;
}

function expire(account, now = Date.now()) {
  for (const item of account.support || []) {
    if (item.endedAt) continue;
    const session = account.sessions.find(row => row.id === item.sessionId);
    const end = Math.min(item.expiresAt, session?.endedAt ?? Infinity);
    if (now >= end) finish(item, end < item.expiresAt ? "signed-out" : "expired", end);
    else if (!session || account.access !== "approved") finish(item, "signed-out", now);
  }
}

function history(account, now = Date.now()) {
  expire(account, now);
  return (account.support || []).map(item => ({
    id: item.id, topic: item.topic, startedAt: item.startedAt, expiresAt: item.expiresAt,
    acknowledgedAt: item.acknowledgedAt || null, endedAt: item.endedAt || null,
    status: item.reason || (item.acknowledgedAt ? "acknowledged" : "waiting"),
    ...(item.endedAt ? {} : { latencyMs: item.latencyMs }),
  }));
}

function queue(directory) {
  const now = Date.now();
  const rows = directory.accounts.flatMap(account =>
    history(account, now).map(item => ({ ...item, accountId: account.id })));
  const open = rows.filter(row => !row.endedAt).sort((a, b) => a.startedAt - b.startedAt);
  const recent = rows.filter(row => row.endedAt).sort((a, b) => b.endedAt - a.endedAt).slice(0, 20);
  return { open, recent };
}

function request(member, body, now = Date.now()) {
  const { account, session } = member;
  const { approved, topic, latencyMs, previousId } = body || {};
  if (approved !== true) fail(400, "Review and approve this request first.");
  if (Object.keys(body).some(key => !["approved", "topic", "latencyMs", "previousId"].includes(key)) ||
      !TOPICS.has(topic) || !Number.isInteger(latencyMs) || latencyMs < 0 || latencyMs > 60_000) {
    fail(400, "Check your connection again and select a support topic.");
  }
  expire(account, now);
  const items = account.support ||= [];
  // A delayed second click or an old tab cannot restart a closed request.
  if (previousId !== (items[0]?.id ?? null) || items.some(item => !item.endedAt)) {
    fail(409, "Support status changed. Review the latest session.");
  }
  items.unshift({ id: randomUUID(), sessionId: session.id, topic, latencyMs,
    startedAt: now, expiresAt: Math.min(session.expiresAt, now + DURATION) });
  if (items.length > 10) items.length = 10;
}

function change(account, id, action, now = Date.now()) {
  expire(account, now);
  const item = account.support?.find(row => row.id === id);
  if (!item) fail(404, "Support request not found.");
  if (item.endedAt) {
    if (action === "cancel") return;
    fail(409, "This support session has ended.");
  }
  if (action === "acknowledge") item.acknowledgedAt ||= now;
  else if (action === "cancel" || action === "close") finish(item, action === "cancel" ? "cancelled" : "closed", now);
  else fail(400, "Unknown support action.");
}

module.exports = { history, queue, request, change, expire, DURATION };
