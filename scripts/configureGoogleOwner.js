"use strict";

// Run from a trusted server console with the SIA account store configured.
// No public enrollment URL, first-login promotion or password is involved.
require("dotenv").config({ quiet: true });
const { createAccountStore } = require("../server/accounts/store");

async function configureOwner(store, email) {
  const target = email?.trim().toLowerCase();
  if (!target || !target.includes("@")) throw new Error("Set SIA_OWNER_EMAIL for this command only.");
  const directory = await store.read("directory");
  const matches = directory.accounts.filter(row => !row.username && row.subject &&
    row.email?.toLowerCase() === target);
  if (!directory.clientId || matches.length !== 1 || matches[0].access !== "approved" || !matches[0].lastLogin) {
    throw new Error("Expected one previously verified and approved Google sign-in.");
  }
  const subject = matches[0].subject;
  return store.update("owner", record => {
    if (record.subject || record.clientId) {
      if (record.subject !== subject || record.clientId !== directory.clientId) {
        throw new Error("A different owner is already configured. No changes were made.");
      }
      return "Owner already configured.";
    }
    record.clientId = directory.clientId;
    record.subject = subject;
    record.sessions = [];
    return "Verified Google owner configured.";
  });
}

if (require.main === module) {
  configureOwner(createAccountStore(), process.env.SIA_OWNER_EMAIL)
    .then(message => console.log(message))
    .catch(error => {
      console.error(error.message.startsWith("Expected ") || error.message.startsWith("Set SIA_OWNER_EMAIL") ||
        error.message.startsWith("A different owner") ? error.message : "Owner configuration failed. Check account storage.");
      process.exitCode = 1;
    });
}

module.exports = { configureOwner };
