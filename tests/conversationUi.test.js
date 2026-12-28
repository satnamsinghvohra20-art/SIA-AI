const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSource = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
const htmlSource = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");

test("a fact change distinguishes a pending database sync from a saved change", async () => {
  const render = [];
  const warnings = [];
  const source = appSource.slice(appSource.indexOf("async function applyKnowledgeChange("), appSource.indexOf("function renderKnowledgeData("));
  const apply = require("node:vm").runInNewContext(source + "\napplyKnowledgeChange", {
    renderKnowledgeData: data => render.push(data), showMemorySyncStatus: value => warnings.push(value),
  });
  const reply = (status, data, pending = false) => new Response(JSON.stringify(data), {
    status, headers: pending ? { "X-SIA-Memory": "pending" } : {},
  });
  const data = { ok: true, knowledge: { facts: [] } };
  await apply(reply(200, data));
  await assert.rejects(apply(reply(503, data, true)), /sync.*pending/i);
  await assert.rejects(apply(reply(400, { error: "Invalid memory." })), /Invalid memory/);
  assert.deepEqual(warnings, ["degraded"]);
  assert.deepEqual(render, [data.knowledge, data.knowledge]);
});

test("login refreshes valid conversations before restoring the saved chat", () => {
  const loginStart = appSource.indexOf("async function startWorkspace()");
  const loginEnd = appSource.indexOf("startWorkspace();", loginStart);
  assert.ok(loginStart >= 0 && loginEnd > loginStart, "login handler should be present");
  const loginHandler = appSource.slice(loginStart, loginEnd);
  assert.match(loginHandler, /if \(!await verifyWorkspace\(\)\) return;[\s\S]+await initializeConversations\(\);/);
  assert.doesNotMatch(htmlSource, /id="login-form"/);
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
  assert.ok(historyLoader.includes("editable: m.editable"), "recent saved user messages should expose their edit action");
  assert.ok(appSource.includes('className = "edit-message-btn"'));
  assert.ok(appSource.includes('/edit`, {'), "edited prompts should update the saved conversation before resending");
  assert.ok(appSource.includes("renderedMessages.slice(editIndex + 1).forEach((element) => element.remove())"), "resending an edit should remove stale later messages from the visible chat");
  assert.ok(htmlSource.includes('app.js?v=2.7.90'), "load the current chat and voice script");
  assert.ok(htmlSource.includes('style.css?v=2.6.28'), "the updated chat controls must bypass the prior cached stylesheet");
  assert.ok(htmlSource.includes('fileDownload.js?v=1.0.0'), "the safe generated-file download helper should load before chat rendering");
  assert.ok(appSource.includes('eventName === "media_intent"'), "media requests from chat should open the Media Studio rather than reach a text-only model");
  assert.ok(appSource.includes('if (data.mediaIntent) openMediaStudioFromIntent(data.mediaIntent)'), "voice and REST chat responses should open the media studio for generated media");
  assert.ok(appSource.includes('if (data.mediaIntent) {'), "Device Control results should detect media intents before rendering device-task snapshots");
  assert.ok(appSource.includes('await openMediaStudioFromIntent(data.mediaIntent)'), "media requests submitted inside Device Control should open Media Studio");
  const mediaOpenStart = appSource.indexOf("async function openMediaStudioFromIntent(intent)");
  const mediaOpenEnd = appSource.indexOf("function showMediaOutput", mediaOpenStart);
  assert.ok(appSource.slice(mediaOpenStart, mediaOpenEnd).includes("closeDevicePanel();"), "media requests should close Device Control before showing their result");
  assert.ok(appSource.includes("SIA received the media result, but could not load its preview."), "a failed media preview should not look like a successful result");
  assert.ok(appSource.includes('conversationId: activeConversationId'), "Device Control media requests should be associated with the current chat");
  assert.ok(appSource.includes('if (intent.taskId && intent.ready === true)'), "a completed free image should appear in the media studio without another Generate click");
  assert.ok(appSource.includes('eventName === "stream_done"'), "chat should handle the completed model event");
  assert.ok(appSource.includes('modelNameSpan.textContent = `${modelLabel} · ${category}`'), "chat should show which cloud or local model actually answered");
  assert.ok(appSource.includes('method: "PATCH"'), "chat titles should be editable from previous chats");
  assert.ok(appSource.includes('aria-label="Chat title"'));
  assert.doesNotMatch(appSource, /window\.prompt\("Rename chat/);
  assert.ok(appSource.includes('"Delete chat: " + title'));
  assert.ok(appSource.includes('remove.textContent = "Delete chat"'));
  assert.ok(appSource.includes('JSON.stringify({ confirm: true })'));
  assert.ok(appSource.includes('renameButton.setAttribute("aria-label"'));
  assert.ok(appSource.includes('/pin`'), "chats should be pinnable from previous chats");
  assert.ok(appSource.includes('aria-label", item.pinned ? `Unpin chat: ${title}` : `Pin chat: ${title}`'));
  assert.ok(htmlSource.includes('id="knowledge-export-btn"'));
  assert.ok(appSource.includes('fetch("/api/memory/export"'));
  assert.ok(appSource.includes("download-response-btn"), "assistant answers should be downloadable as Markdown files");
  assert.ok(appSource.includes("download-code-btn"), "fenced code should be downloadable using a safe extension");
});

test("assistant replies expose copy controls in restored and streamed chat messages", () => {
  assert.ok(appSource.includes("function attachResponseCopyButton(button, readText)"));
  assert.ok(appSource.includes("navigator.clipboard.writeText(text)"));
  assert.ok(appSource.includes('attachResponseCopyButton(el.querySelector(".copy-response-btn"), () => answer)'));
  assert.ok(appSource.includes('attachResponseCopyButton(copyResponseBtn, () => accumulatedContent)'));
  assert.ok(appSource.includes('copyResponseBtn.style.display = "inline-flex"'));
  assert.match(appSource, /button\.textContent = "✓ Copied"/);
  assert.match(appSource, /button\.textContent = "Copy failed"/);
});

test("provider reasoning stays private and is not streamed into user-facing chat", () => {
  const serverSource = fs.readFileSync(path.join(__dirname, "..", "server", "index.js"), "utf8");
  const styleSource = fs.readFileSync(path.join(__dirname, "..", "client", "style.css"), "utf8");

  assert.doesNotMatch(serverSource, /sendEvent\("reasoning"/);
  assert.doesNotMatch(serverSource, /reasoning:\s*streamResult\.reasoning/);
  assert.doesNotMatch(appSource, /Neural Reasoning Process|reasoning-accordion|eventName === "reasoning"/);
  assert.doesNotMatch(styleSource, /\.reasoning-(?:accordion|header|body)/);
});

test("AI usage view discloses whether paid model routing is blocked or enabled", () => {
  assert.ok(appSource.includes("data.freeOnly ? \"Free-only mode is on; paid model overrides are blocked.\""));
  assert.ok(appSource.includes("Paid model routing is enabled and may use credits."));
  assert.ok(appSource.includes("Daily OpenRouter cap:"));
  assert.ok(appSource.includes("Paid requests are blocked until the durable daily budget database is available."));
  assert.ok(appSource.includes("account.freeDailyRemaining"), "the usage view should report the remaining free-model quota");
  assert.ok(appSource.includes('fetch("/api/desktop-companion/status"'), "the usage view should report whether the local model fallback can be reached");
  assert.ok(appSource.includes("Local PC companion: disconnected"));
  assert.ok(htmlSource.includes('voiceActivity.js?v=1.0.20'), "load the matching PC speech preparation helper");
});
