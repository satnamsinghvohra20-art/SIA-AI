const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSource = fs.readFileSync(path.join(__dirname, "..", "client", "app.js"), "utf8");
const htmlSource = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");

test("chat selection stays with its tab and optional browser storage cannot stop chat or voice setup", () => {
  const helperStart = appSource.indexOf("const ACTIVE_CONVERSATION_KEY =");
  const helperEnd = appSource.indexOf("// Keep drafts in this signed-in tab only", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helpers = appSource.slice(helperStart, helperEnd);
  const shared = new Map();
  const makeTab = (state = null, blocked = false) => {
    const history = {
      state,
      replaceState(nextState) { this.state = nextState; },
    };
    const storage = {
      getItem(key) { if (blocked) throw new Error("storage blocked"); return shared.get(key) ?? null; },
      setItem(key, value) { if (blocked) throw new Error("storage blocked"); shared.set(key, String(value)); },
    };
    const context = require("node:vm").runInNewContext(
      helpers + "\nglobalThis.__chatTestApi = { get active() { return activeConversationId; }, setActiveConversationId, readPreference, savePreference };",
      { localStorage: storage, window: { history } }
    );
    context.__chatTestApi.history = history;
    return context.__chatTestApi;
  };

  const firstTab = makeTab();
  assert.equal(firstTab.active, "default");
  assert.equal(firstTab.history.state.siaConversationId, "default", "startup should snapshot the shared choice into this tab");
  firstTab.setActiveConversationId("chat_one");
  const secondTab = makeTab();
  assert.equal(secondTab.active, "chat_one", "a new tab may inherit the last selected chat");
  secondTab.setActiveConversationId("chat_two");
  assert.equal(makeTab(firstTab.history.state).active, "chat_one", "reload must restore the first tab's own chat");
  assert.equal(makeTab(secondTab.history.state).active, "chat_two", "reload must restore the second tab's own chat");

  const blockedTab = makeTab(null, true);
  assert.equal(blockedTab.active, "default");
  assert.doesNotThrow(() => blockedTab.setActiveConversationId("chat_three"));
  assert.equal(blockedTab.active, "chat_three", "in-tab history should keep working when localStorage is denied");
  assert.doesNotThrow(() => blockedTab.readPreference("sia_voice_mode"));
  assert.doesNotThrow(() => blockedTab.savePreference("sia_voice_mode", false));
});

test("pending actions are isolated by chat and view and settle on success and network failure", async () => {
  const start = appSource.indexOf("const pendingChatPosts =");
  const end = appSource.indexOf("function stopWatchingChatWork(", start);
  const replies = [];
  const ctx = {
    historyGeneration: 1,
    fetch: (url, options) => new Promise((resolve, reject) => replies.push({ url, options, resolve, reject })),
  };
  require("node:vm").runInNewContext(appSource.slice(start, end), ctx);
  const submitted = ctx.postInConversation("first", "/api/device/command", { method: "POST" });
  const decision = ctx.postInConversation("second", "/api/device/confirm", { method: "POST" });
  assert.equal(ctx.awaitingEarlierPost("first", 1), false);
  assert.equal(ctx.awaitingEarlierPost("first", 2), true);
  assert.equal(ctx.awaitingEarlierPost("unrelated", 2), false);
  replies[0].resolve("accepted");
  assert.equal(await submitted, "accepted");
  assert.equal(ctx.awaitingEarlierPost("first", 2), false);
  assert.equal(ctx.awaitingEarlierPost("second", 2), true);
  replies[1].reject(new Error("offline"));
  await assert.rejects(decision, /offline/);
  assert.equal(ctx.awaitingEarlierPost("second", 2), false);
  assert.equal(replies.length, 2);
});

test("Council renders only usable replies and accurately counts them after partial failure", () => {
  const start = appSource.indexOf("function renderConsensusPerspectives(");
  const render = require("node:vm").runInNewContext(
    appSource.slice(start, appSource.indexOf("\n}", start) + 2) + "\nrenderConsensusPerspectives",
    { escapeHtml: text => text, formatMarkdown: text => text }
  );
  const one = { success: true, label: "Reviewer", specialty: "Review", response: "A short reply." };
  const missing = { success: false, error: "Service unavailable" };
  const result = render([one, missing, missing]);
  assert.match(result, /1 of 3 replies received/i);
  assert.equal((result.match(/class="consensus-card"/g) || []).length, 1);
  assert.doesNotMatch(result, /A short reply\.\.\./);
  assert.equal(render([missing, null, { success: true }]), "");
  assert.match(render([one, one]), /2 of 2 replies received/i);
  assert.match(render([{ ...one, response: "a".repeat(451) }]), /a{450}…/);
});

test("browser receipt booleans do not become action link labels", () => {
  const start = appSource.indexOf("function actionLinkLabel(");
  const end = appSource.indexOf("function addAssistantMessage(", start);
  assert.ok(start >= 0 && end > start);
  const label = require("node:vm").runInNewContext(appSource.slice(start, end) + "\nactionLinkLabel", { URL });
  const url = "https://www.youtube.com/results?search_query=private";
  assert.equal(label({ opened: true }, url), "youtube.com");
  assert.equal(label({ opened: "YouTube" }, url), "YouTube");
  assert.equal(label({ opened: true, to: "Help desk" }, url), "Help desk");
  assert.equal((appSource.match(/actionLinkLabel\(res, safeUrl\)/g) || []).length, 2);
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

  const refreshStart = appSource.indexOf("async function refreshConversationList(");
  const refreshEnd = appSource.indexOf("async function initializeConversations()", refreshStart);
  const refreshHandler = appSource.slice(refreshStart, refreshEnd);
  assert.ok(refreshHandler.includes("conversationItems.some((item) => item.id === activeConversationId)"));
  assert.ok(refreshHandler.includes("setActiveConversationId(replacement)"), "a repaired selection must be saved for this tab and fresh tabs");
  const historyStart = appSource.indexOf("function loadHistory(before = null,");
  assert.ok(historyStart > 0 && refreshStart > 0);
  const historyEnd = appSource.indexOf("function renderConversationList", historyStart);
  const historyLoader = appSource.slice(historyStart, historyEnd);
  assert.ok(historyLoader.includes("if (!r.ok) throw new Error"), "failed history requests should not look like empty chats");
  assert.ok(historyLoader.includes("This may be temporary; retry before starting over."));
  assert.ok(historyLoader.includes('retry.textContent = "Retry"'));
  assert.ok(historyLoader.includes("editable: m.editable"), "recent saved user messages should expose their edit action");
  assert.ok(appSource.includes('className = "edit-message-btn"'));
  assert.ok(appSource.includes('/edit`, {'), "edited prompts should update the saved conversation before resending");
  assert.ok(appSource.includes("renderedMessages.slice(editIndex + 1).forEach((element) => element.remove())"), "resending an edit should remove stale later messages from the visible chat");
  assert.ok(htmlSource.includes('app.js?v=2.7.105'), "load the current chat and voice script");
  assert.ok(htmlSource.includes('workflows.js?v=1.0.2'), "load the current meeting workflow");
  assert.ok(htmlSource.includes('style.css?v=2.6.29'), "the updated chat controls must bypass the prior cached stylesheet");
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
  assert.ok(htmlSource.includes('voiceActivity.js?v=1.0.21'), "load the matching PC speech preparation helper");
});
