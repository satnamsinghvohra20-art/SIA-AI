const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSource = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
const htmlSource = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");

test("login refreshes valid conversations before restoring the saved chat", () => {
  const loginStart = appSource.indexOf('loginForm.addEventListener("submit"');
  const loginEnd = appSource.indexOf("// Check whether this deployment requires a password", loginStart);
  assert.ok(loginStart >= 0 && loginEnd > loginStart, "login handler should be present");
  const loginHandler = appSource.slice(loginStart, loginEnd);
  assert.ok(loginHandler.includes("await initializeConversations();"));
  assert.ok(!loginHandler.includes("loadHistory();"), "login should not restore a possibly stale local conversation id directly");

  const refreshStart = appSource.indexOf("async function refreshConversationList()");
  const refreshEnd = appSource.indexOf("async function initializeConversations()", refreshStart);
  const refreshHandler = appSource.slice(refreshStart, refreshEnd);
  assert.ok(refreshHandler.includes("conversationItems.some((item) => item.id === activeConversationId)"));
  assert.ok(refreshHandler.includes('localStorage.setItem(ACTIVE_CONVERSATION_KEY, activeConversationId)'));
  assert.ok(htmlSource.includes('app.js?v=2.7.10'), "the updated chat recovery code must bypass the prior cached app script");
});
