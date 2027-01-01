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

module.exports = { ownerMemoryId, withOwnerMemory, currentOwnerMemory };
