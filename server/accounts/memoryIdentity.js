"use strict";

const { createHash } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");

// Carry the verified account through nested planner steps and background
// tasks without changing the browser ID used by the hardware bridges.
const workspace = new AsyncLocalStorage();
const withOwnerMemory = (memoryId, next) => workspace.run(memoryId, next);
const currentOwnerMemory = () => workspace.getStore();

// This stable key must survive cookie changes, server reinstalls and rotations
// of SESSION_SECRET. The input is a verified Google subject, never an email.
function ownerMemoryId(subject) {
  if (typeof subject !== "string" || !subject.trim() || subject.length > 255) {
    throw new Error("A verified owner identity is required.");
  }
  return "owner-" + createHash("sha256").update("sia-google-memory-v1:" + subject).digest("hex");
}

// Trusted offline import only. The operator must identify which owner made
// the export. The browser UUID alone cannot establish that relationship.
function bindLegacyExport(backup, config, target) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(backup?.sessionId)
      || typeof backup.sessionId !== "string") {
    throw new Error("Expected an old browser export.");
  }
  if (!config?.clientId || !config.subject || !Array.isArray(config.sessions)) {
    throw new Error("Owner sign-in is not configured.");
  }
  if (target === "primary") return { ...backup, sessionId: ownerMemoryId(config.subject) };
  const invite = config.invite;
  if (target !== "invited" || invite?.role !== "owner" || invite.clientId !== config.clientId ||
      !invite.chatId || !invite.subject || invite.subject === config.subject || !Array.isArray(invite.sessions)) {
    throw new Error("A verified second owner is required.");
  }
  return { ...backup, sessionId: ownerMemoryId(invite.subject) };
}

module.exports = { ownerMemoryId, bindLegacyExport, withOwnerMemory, currentOwnerMemory };
