"use strict";

// Trusted console only. Never send an invitation or publish the email.
const { randomUUID } = require("node:crypto");
const { createAccountStore } = require("../server/accounts/store");

async function configureInvite(store, email, { revoke = false, promote = false } = {}) {
  const target = email?.trim().toLowerCase();
  if (!/^[a-z0-9.]+@gmail\.com$/.test(target || "") || target.length > 254) {
    throw new Error("Set SIA_INVITE_EMAIL to one Gmail address.");
  }
  return store.update("owner", owner => {
    if (!owner.clientId || !owner.subject || !Array.isArray(owner.sessions)) {
      throw new Error("Set up the verified owner first.");
    }
    if (owner.invite && (owner.invite.email !== target || owner.invite.clientId !== owner.clientId)) {
      throw new Error("A different invitation already exists.");
    }
    if (revoke && promote) throw new Error("Choose one invitation action.");
    if (promote) {
      if (!owner.invite?.chatId || owner.invite.subject === owner.subject || !Array.isArray(owner.invite.sessions)) {
        throw new Error("Configure a separate matching invitation first.");
      }
      if (owner.invite.role === "owner") return "Second owner already configured.";
      owner.invite.role = "owner";
      owner.invite.sessions = [];
      return "Second owner configured. Sign in through Google.";
    }
    if (revoke) {
      if (!owner.invite) throw new Error("No invitation is configured.");
      delete owner.invite;
      return "Invitation revoked and invited sessions closed.";
    }
    if (owner.invite) return "Invitation already configured.";
    owner.invite = { clientId: owner.clientId, email: target, subject: null, sessions: [], chatId: randomUUID() };
    return "One private Google invitation configured.";
  });
}

if (require.main === module) {
  require("dotenv").config({ quiet: true });
  const mode = process.argv[2];
  if (!["allow", "promote", "revoke"].includes(mode)) {
    console.error("Choose allow, promote or revoke.");
    process.exitCode = 1;
  } else {
    configureInvite(createAccountStore(), process.env.SIA_INVITE_EMAIL, { revoke: mode === "revoke", promote: mode === "promote" })
      .then(message => console.log(message))
      .catch(() => {
        console.error("Could not update access. Check the owner, invited account and private storage configuration.");
        process.exitCode = 1;
      });
  }
}

module.exports = { configureInvite };
