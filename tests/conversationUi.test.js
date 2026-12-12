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
  const historyStart = appSource.indexOf("function loadHistory(before = null)");
  const historyEnd = appSource.indexOf("function renderConversationList", historyStart);
  const historyLoader = appSource.slice(historyStart, historyEnd);
  assert.ok(historyLoader.includes("if (!r.ok) throw new Error"), "failed history requests should not look like empty chats");
  assert.ok(historyLoader.includes("This may be temporary; retry before starting over."));
  assert.ok(historyLoader.includes('retry.textContent = "Retry"'));
  assert.ok(htmlSource.includes('app.js?v=2.7.22'), "the updated chat and media controls must bypass the prior cached app script");
  assert.ok(appSource.includes('eventName === "media_intent"'), "media requests from chat should open the Media Studio rather than reach a text-only model");
  assert.ok(appSource.includes('method: "PATCH"'), "chat titles should be editable from previous chats");
  assert.ok(appSource.includes('renameButton.setAttribute("aria-label"'));
  assert.ok(appSource.includes('/pin`'), "chats should be pinnable from previous chats");
  assert.ok(appSource.includes('aria-label", item.pinned ? `Unpin chat: ${title}` : `Pin chat: ${title}`'));
  assert.ok(htmlSource.includes('id="knowledge-export-btn"'));
  assert.ok(appSource.includes('fetch("/api/memory/export"'));
});
