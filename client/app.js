const chatWindow = document.getElementById("chat-window");
const emptyState = document.getElementById("empty-state");
const composer = document.getElementById("composer");
const input = document.getElementById("message-input");
const sendBtn = document.getElementById("send-btn");
const micBtn = document.getElementById("mic-btn");
const voiceToggleBtn = document.getElementById("voice-toggle-btn");
const liveVoiceBtn = document.getElementById("live-voice-btn");
const liveRecognitionLanguageSelect = document.getElementById("live-recognition-language");
const overrideSelect = document.getElementById("override-select");
const accountsButton = document.getElementById("accounts-btn");
const ownerSignout = document.getElementById("owner-signout");
ownerSignout.addEventListener("click", async () => {
  ownerSignout.disabled = true;
  try {
    const result = await fetch("/api/accounts/logout", {
      method: "POST", headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1" }, body: "{}",
    });
    if (!result.ok) throw new Error("Sign-out failed.");
    try { savePreference("sia-account-changed", Date.now()); } catch { /* Storage is optional. */ }
    showLogin();
  } catch {
    ownerSignout.disabled = false;
    ownerSignout.textContent = "Retry sign out";
  }
});
accountsButton.addEventListener("click", () => { location.assign("/accounts.html"); });
window.addEventListener("storage", event => {
  if (event.key === "sia-account-changed") showLogin();
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
const newChatBtn = document.getElementById("new-chat-btn");
const chatHistoryBtn = document.getElementById("chat-history-btn");
const chatHistoryList = document.getElementById("chat-history-list");
const chatHistoryItems = document.getElementById("chat-history-items");
const chatHistorySearch = document.getElementById("chat-history-search");
const ACTIVE_CONVERSATION_KEY = "sia_active_conversation";
const TAB_CONVERSATION_STATE_KEY = "siaConversationId";
const CONVERSATION_ID_PATTERN = /^(?:default|[a-zA-Z0-9_-]{1,128})$/;
function readPreference(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}
function savePreference(key, value) {
  try { localStorage.setItem(key, String(value)); } catch (_) { /* Browser storage is optional. */ }
}
function validConversationId(value) {
  return typeof value === "string" && CONVERSATION_ID_PATTERN.test(value);
}
function restoreActiveConversationId() {
  try {
    const tabConversationId = window.history.state?.[TAB_CONVERSATION_STATE_KEY];
    if (validConversationId(tabConversationId)) return tabConversationId;
  } catch (_) { /* Fall back to the shared preference for a new tab. */ }
  const savedConversationId = readPreference(ACTIVE_CONVERSATION_KEY);
  return validConversationId(savedConversationId) ? savedConversationId : "default";
}
let activeConversationId = restoreActiveConversationId();
function setActiveConversationId(value) {
  activeConversationId = validConversationId(value) ? value : "default";
  savePreference(ACTIVE_CONVERSATION_KEY, activeConversationId);
  try {
    const currentState = window.history.state;
    const nextState = currentState && typeof currentState === "object" && !Array.isArray(currentState)
      ? { ...currentState }
      : {};
    nextState[TAB_CONVERSATION_STATE_KEY] = activeConversationId;
    window.history.replaceState(nextState, "");
  } catch (_) { /* A tab state failure must not interrupt chat work. */ }
}
// Snapshot the initial choice into this tab before any other tab can change the shared default.
setActiveConversationId(activeConversationId);
// Keep drafts in this signed-in tab only, including files and unsent cards.
// Never write them to web storage or turn edits into new messages.
const conversationDrafts = new Map();
let conversationItems = [];
let historyGeneration = 0;
let conversationSearchTimer = null;
let conversationSearchGeneration = 0;
let conversationListRequest = 0;

// Available Models Catalog Elements
const modelsCatalogBtn = document.getElementById("models-catalog-btn");
const modelsOverlay = document.getElementById("models-overlay");
const modelsCloseBtn = document.getElementById("models-close-btn");
const modelsSearchInput = document.getElementById("models-search-input");
const modelsClearBtn = document.getElementById("models-clear-btn");
const modelsFilterTabs = document.getElementById("models-filter-tabs");
const modelsGrid = document.getElementById("models-grid");
const modelsCountBadge = document.getElementById("models-count-badge");
const modelUsageSummary = document.getElementById("model-usage-summary");
const modelsBtnLabel = document.getElementById("models-btn-label");
const mediaStudioBtn = document.getElementById("media-studio-btn");
const mediaOverlay = document.getElementById("media-overlay");
const mediaCloseBtn = document.getElementById("media-close-btn");
const mediaProviderStatus = document.getElementById("media-provider-status");
const mediaKindSelect = document.getElementById("media-kind");
const mediaActionSelect = document.getElementById("media-action");
const mediaRatioSelect = document.getElementById("media-ratio");
const mediaUploadLabel = document.getElementById("media-upload-label");
const mediaDurationField = document.getElementById("media-duration-field");
const mediaPrompt = document.getElementById("media-prompt");
const mediaUpload = document.getElementById("media-upload");
const mediaUploadTitle = document.getElementById("media-upload-title");
const mediaUploadHelp = document.getElementById("media-upload-help");
const mediaGenerateBtn = document.getElementById("media-generate-btn");
const mediaJobStatus = document.getElementById("media-job-status");
const mediaResult = document.getElementById("media-result");
let mediaConfig = null;
let mediaJobPending = false;
let mediaConfigRequest = 0;

// Council of AI & Knowledge Graph Elements
const consensusToggleBtn = document.getElementById("consensus-toggle-btn");
const knowledgeBtn = document.getElementById("knowledge-btn");
const knowledgeOverlay = document.getElementById("knowledge-overlay");
const knowledgeCloseBtn = document.getElementById("knowledge-close-btn");
const knowledgeExportBtn = document.getElementById("knowledge-export-btn");
const forgetContextBtn = document.getElementById("forget-context-btn");
const knowledgeCountBadge = document.getElementById("knowledge-count-badge");
const knowledgeUserCard = document.getElementById("knowledge-user-card");
const knowledgeProjectsCard = document.getElementById("knowledge-projects-card");
const knowledgeContactsCard = document.getElementById("knowledge-contacts-card");
const knowledgeFactsList = document.getElementById("knowledge-facts-list");
const addFactBtn = document.getElementById("add-fact-btn");

// Multimodal File Upload Elements
const attachBtn = document.getElementById("attach-btn");
const fileInput = document.getElementById("file-input");
const filePreviewBar = document.getElementById("file-preview-bar");
const dropZoneOverlay = document.getElementById("drop-zone-overlay");

let isConsensusModeActive = false;
let pendingAttachedFiles = [];

// Live Voice Elements
const liveVoiceOverlay = document.getElementById("live-voice-overlay");
const liveStatusText = document.getElementById("live-status-text");
const liveModelBadge = document.getElementById("live-model-badge");
const liveModelName = document.getElementById("live-model-name");
const liveCloseBtn = document.getElementById("live-close-btn");
const liveOrb = document.getElementById("live-orb");
const orbHint = document.getElementById("orb-hint");
const liveUserCaption = document.getElementById("live-user-caption");
const liveAssistantCaption = document.getElementById("live-assistant-caption");
const liveMicStatus = document.getElementById("live-mic-status");
const liveAudioBars = Array.from(document.querySelectorAll("#orb-audio-bars span"));
const liveMuteBtn = document.getElementById("live-mute-btn");
const liveMuteLabel = document.getElementById("live-mute-label");
const liveInterruptBtn = document.getElementById("live-interrupt-btn");
const liveEndBtn = document.getElementById("live-end-btn");
const liveSpeedBtn = document.getElementById("live-speed-btn");
const liveAgentSelect = document.getElementById("live-agent-select");
const voiceEngineSelect = document.getElementById("voice-engine-select");
const neuralVoiceSelect = document.getElementById("neural-voice-select");

// Global Speech Settings
let currentSpeechRate = 1.0;
const SPEECH_RATES = [1.0, 1.2, 1.5, 0.85];
const VOICE_PROFILE_VERSION_KEY = "sia_voice_profile_version";
const VOICE_PROFILE_VERSION = "natural-conversation-v1";
const savedVoiceProfileVersion = readPreference(VOICE_PROFILE_VERSION_KEY);
let currentVoiceEngine = savedVoiceProfileVersion === VOICE_PROFILE_VERSION
  ? (readPreference("sia_voice_engine") || "elevenlabs")
  : "elevenlabs";
let currentNeuralVoiceId = readPreference("sia_neural_voice_id") || "Xb7hH8MSUJpSbSDYk0k2";

function setVoiceEngine(engine, persist = true) {
  currentVoiceEngine = engine === "elevenlabs" ? "elevenlabs" : "browser";
  if (voiceEngineSelect) voiceEngineSelect.value = currentVoiceEngine;
  if (neuralVoiceSelect) neuralVoiceSelect.hidden = currentVoiceEngine !== "elevenlabs";
  if (persist) savePreference("sia_voice_engine", currentVoiceEngine);
}

if (voiceEngineSelect) {
  voiceEngineSelect.value = currentVoiceEngine;
  if (neuralVoiceSelect) {
    neuralVoiceSelect.hidden = currentVoiceEngine !== "elevenlabs";
    neuralVoiceSelect.value = currentNeuralVoiceId;
  }
  voiceEngineSelect.addEventListener("change", (e) => {
    setVoiceEngine(e.target.value);
  });
}

if (neuralVoiceSelect) {
  neuralVoiceSelect.addEventListener("change", (e) => {
    currentNeuralVoiceId = e.target.value;
    savePreference("sia_neural_voice_id", currentNeuralVoiceId);
  });
}

function showLogin() {
  document.body.hidden = true;
  conversationDrafts.clear();
  try {
    if (isLiveModeActive) closeLiveMode();
    cancelVoiceCapture();
    document.getElementById("mic-check-dialog")?.close();
  } finally {
    location.replace("/");
  }
}

// The server has already checked the page cookie. Recheck the role before
// restoring saved conversations and when returning from another tab.
async function verifyWorkspace() {
  const [status, response] = await Promise.all([
    fetch("/api/auth-status", { cache: "no-store" }),
    fetch("/api/accounts/current", { cache: "no-store" }).catch(() => null),
  ]);
  if (!status.ok) throw new Error("Could not check sign-in.");
  const { authRequired } = await status.json();
  if (authRequired === false) return true; // password-free local development
  if (!response?.ok) throw new Error("Account status unavailable");
  const current = await response.json();
  if (current.role !== "owner") {
    showLogin();
    return false;
  }
  accountsButton.hidden = current.googleOnly === true;
  ownerSignout.hidden = false;
  return true;
}

async function startWorkspace() {
  try {
    if (!await verifyWorkspace()) return;
  } catch {
    document.getElementById("app-root").hidden = true;
    document.getElementById("auth-retry").hidden = false;
    return;
  }
  loadModels();
  await initializeConversations();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) verifyWorkspace().catch(() => { /* Keep the current view during a temporary outage. */ });
  });
}
startWorkspace();

let historyBefore = null;
let historyHasMore = false;
let historyLoading = false;
let historyLoadToken = 0;
let editingMessageId = null;
let editingConversationId = null;
let editingMessageElement = null;
let chatWorkWatch = null;

// Until the server receives a POST it can legitimately report an idle chat.
// Keep only its chat and view IDs while the browser waits for response headers.
const pendingChatPosts = new Set();
async function postInConversation(conversationId, url, options) {
  const request = { conversationId, generation: historyGeneration };
  pendingChatPosts.add(request);
  try {
    return await fetch(url, options);
  } finally {
    pendingChatPosts.delete(request);
  }
}

function awaitingEarlierPost(conversationId, generation) {
  for (const request of pendingChatPosts) {
    if (request.conversationId === conversationId && request.generation !== generation) return true;
  }
  return false;
}

function stopWatchingChatWork(history) {
  if (!chatWorkWatch) return;
  const deviceTurnId = chatWorkWatch.deviceTurnId;
  clearTimeout(chatWorkWatch.timer);
  chatWorkWatch.notice.remove();
  chatWorkWatch = null;
  sendBtn.disabled = false;
  setDeviceBusy(false);
  if (deviceTurnId) {
    clearDeviceWorkingLine();
    const replies = history?.messages?.filter(m => m.clientTurnId === deviceTurnId && m.role === "assistant");
    if (replies?.length === 1) {
      deviceInstruction.value = "";
      deviceLogLine("Recovered the saved reply", "info");
      deviceLogLine(replies[0].content, "info");
    } else {
      deviceLogLine("I couldn't confirm the result. Check this chat and the device before repeating the action.", "error");
    }
  }
}

// After a refresh, check the original operation without submitting it again.
// Only fetch the transcript once the server has finished recording the result.
function watchChatWork(conversationId, generation, uncertain = false, deviceTurnId = null, waitingText = "") {
  if (chatWorkWatch) {
    if (deviceTurnId) chatWorkWatch.deviceTurnId = deviceTurnId;
    return;
  }
  const notice = document.createElement("div");
  notice.id = "chat-work-notice";
  notice.setAttribute("role", "status");
  const progress = waitingText || "SIA is still working. The result will appear here.";
  notice.textContent = uncertain ? "Checking the original chat for a result…" : progress;
  chatWindow.appendChild(notice);
  scrollToBottom();
  sendBtn.disabled = true;
  setDeviceBusy(true);
  const watch = chatWorkWatch = { notice, timer: null, deviceTurnId };
  const current = () => chatWorkWatch === watch && generation === historyGeneration && conversationId === activeConversationId;
  const query = new URLSearchParams({ conversationId, activity: "1" });
  const receiptDeadline = Date.now() + 90_000;
  let delay = 800;
  let failures = 0;
  const check = async () => {
    if (!current()) return;
    try {
      if (awaitingEarlierPost(conversationId, generation)) {
        // Do not use an idle response from before the request arrived. If
        // the connection stalls, offer the same read-only retry as below.
        if (Date.now() >= receiptDeadline) throw new Error("Still waiting for the request receipt.");
        watch.timer = setTimeout(check, delay);
        return;
      }
      const response = await fetch("/api/history?" + query, {
        credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(12_000),
      });
      if (!current()) return;
      if (response.status === 401) { stopWatchingChatWork(); showLogin(); return; }
      if (response.status === 404) {
        stopWatchingChatWork();
        addErrorMessage("This chat is no longer available. Open Previous chats to choose another.");
        return;
      }
      if (!response.ok) throw new Error();
      const status = await response.json();
      if (!current()) return;
      if (typeof status?.inProgress !== "boolean") throw new Error("Missing chat status");
      if (status.inProgress === false && !historyLoading) {
        // Another task can start between this poll and the history read.
        // A successful status poll alone doesn't recover the reply. Keep
        // the same turn and cursor until the transcript read succeeds.
        await loadHistory(null, null, watch);
        if (!current()) return;
      }
      failures = 0;
      notice.textContent = progress;
      delay = 1000;
    } catch {
      if (!current()) return;
      if (++failures >= 3) {
        // Pause polling and keep the original recovery context. A normal
        // initial history load would prepend the reply to older messages.
        notice.classList.add("history-load-error");
        notice.textContent = "The saved result is unavailable. Retry to check again without repeating the task.";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry";
        retry.addEventListener("click", () => {
          if (!current()) return;
          failures = 0;
          delay = 800;
          notice.classList.remove("history-load-error");
          notice.textContent = "Checking the saved result…";
          void check();
        }, { once: true });
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.textContent = "Dismiss";
        dismiss.addEventListener("click", () => {
          if (!current()) return;
          stopWatchingChatWork();
          addErrorMessage("Result unconfirmed. Check the chat or device before repeating the task.");
        });
        notice.append(retry, dismiss);
        if (watch.deviceTurnId) deviceLogLine("Open the chat to retry checking the saved result.", "error");
        return;
      }
      notice.textContent = "Reconnecting to check the result. SIA won’t repeat the task.";
      delay = Math.min(delay * 2, 5000);
    }
    watch.timer = setTimeout(check, delay);
  };
  watch.timer = setTimeout(check, delay);
}

// Responses can arrive out of order, or be dropped after the server saved
// them. Match only this browser's pending turn, never a repeated phrase.
function reconcileChatTurns(messages) {
  const pending = chatWindow.querySelectorAll(".msg[data-client-turn-id]");
  for (const el of pending) {
    const role = el.classList.contains("user") ? "user" : "assistant";
    const matches = messages.filter(m => m.clientTurnId === el.dataset.clientTurnId && m.role === role);
    if (matches.length !== 1 || !matches[0].id) continue;
    if (el.dataset.lostReply) {
      // Render the confirmed record below using the ordinary history path.
      el.remove();
      continue;
    }
    el.dataset.messageId = matches[0].id;
    setMessageTime(el, matches[0].at);
    delete el.dataset.clientTurnId;
  }
}

function loadHistory(before = null, restored = null, recoveryWatch = null) {
  if (historyLoading) return;
  historyLoading = true;
  const loadToken = ++historyLoadToken;
  const generation = historyGeneration;
  const conversationId = activeConversationId;
  const recovering = !before && Boolean(recoveryWatch || document.getElementById("chat-work-notice"));
  const awaitingPost = !before && awaitingEarlierPost(conversationId, generation);
  if (!recovering && awaitingPost) {
    // Display the initial page normally, but only a subsequent read after
    // the receipt can release this chat or confirm the result.
    watchChatWork(conversationId, generation, true);
  }
  const showHistoryError = (message) => {
    if (generation !== historyGeneration || conversationId !== activeConversationId) return;
    if (recovering && !awaitingPost) stopWatchingChatWork();
    let notice = document.getElementById("history-load-error");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "history-load-error";
      notice.className = "history-load-error";
      notice.setAttribute("role", "alert");
      chatWindow.prepend(notice);
    }
    notice.replaceChildren();
    const text = document.createElement("span");
    text.textContent = `${message} This may be temporary; retry before starting over.`;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => loadHistory(before));
    notice.append(text, retry);
  };
  const query = new URLSearchParams({ limit: "50", conversationId });
  if (before) query.set("before", before);
  const page = !before && !recovering && restored?.id === conversationId && restored.page
    ? Promise.resolve(restored.page)
    : fetch(`/api/history?${query}`, { credentials: "same-origin", cache: "no-store", signal: globalThis.AbortSignal?.timeout?.(15_000) })
    .then((r) => {
      if (r.status === 401) {
        if (recovering && generation === historyGeneration) stopWatchingChatWork();
        showLogin();
        return null;
      }
      return r.json().then((data) => {
        if (!r.ok) throw new Error(data.error || `Could not load saved chat (HTTP ${r.status}).`);
        if (recoveryWatch && typeof data?.inProgress !== "boolean") {
          throw new Error("The saved chat response is missing its task status.");
        }
        return data;
      });
    });
  return page.then((data) => {
      if (!data || generation !== historyGeneration || conversationId !== activeConversationId) return;
      // The reader may have scrolled while the older page was in flight.
      const previousHeight = before ? chatWindow.scrollHeight : 0;
      const previousTop = before ? chatWindow.scrollTop : 0;
      document.getElementById("history-load-error")?.remove();
      if (!Array.isArray(data.messages)) throw new Error("SIA returned an invalid saved chat response.");
      if (recovering && !awaitingPost && !data.inProgress) stopWatchingChatWork(data);
      if (!before) reconcileChatTurns(data.messages);
      const existingIds = new Set([...chatWindow.querySelectorAll(".msg[data-message-id]")].map(el => el.dataset.messageId));
      const messages = data.messages.filter(m => !m.id || !existingIds.has(m.id));
      if (!recovering || !existingIds.size) {
        historyBefore = data.nextBefore;
        historyHasMore = Boolean(data.hasMore);
      }
      let olderButton = document.getElementById("load-older-history");
      if (!olderButton && historyHasMore) {
        olderButton = document.createElement("button");
        olderButton.id = "load-older-history";
        olderButton.type = "button";
        olderButton.className = "load-older-history";
        olderButton.textContent = "Load older messages";
        olderButton.addEventListener("click", () => loadHistory(historyBefore));
        chatWindow.prepend(olderButton);
      }
      if (olderButton) olderButton.hidden = !historyHasMore;
      const approvals = !before && !awaitingPost && !data.inProgress && Array.isArray(data.pendingApprovals) ? data.pendingApprovals : [];
      if (!messages.length && !approvals.length && !data.inProgress) return;
      if (emptyState && emptyState.parentElement) emptyState.remove();
      if (messages.length) {
        // Build a whole page off-screen. Scrolling after each message forces
        // the browser to lay out the growing transcript over and over.
        const target = document.createDocumentFragment();
        for (const m of messages) {
          if (m.role === "user") {
            addUserMessage(m.content, { id: m.id, editable: m.editable, at: m.at ?? null, target });
          } else {
            addAssistantMessage(m.content, { modelLabel: "restored", category: "history" }, false, [], false, null,
              { id: m.id, at: m.at ?? null, mediaTaskId: m.mediaTaskId, target });
          }
        }
        // A returning chat can already contain a draft or a pending notice.
        // Insert its history above those controls so they stay within reach.
        const first = before || !recovering
          ? chatWindow.querySelector(".msg, .unsent-draft, #chat-work-notice") : null;
        chatWindow.insertBefore(target, first);
        if (before) chatWindow.scrollTop = previousTop + (chatWindow.scrollHeight - previousHeight);
        else scrollToBottom();
      }
      if (!before && data.inProgress) watchChatWork(conversationId, generation);
      if (recovering && !data.inProgress) refreshConversationList().catch(() => {});
      for (const { taskId, pendingConfirmation } of approvals) {
        if (!taskId || !pendingConfirmation?.confirmationId) continue;
        if ([...document.querySelectorAll(".chat-approval-card")].some(card => card.dataset.taskId === taskId)) continue;
        addAssistantMessage("Waiting for your decision.", { modelLabel: "Device Control", category: "device_control" }, false,
          [], false, null, { at: null });
        renderChatApprovalCard(chatWindow.lastElementChild?.querySelector(".bubble"), taskId, pendingConfirmation);
        scrollToBottom();
      }
    })
    .catch((error) => {
      if (recoveryWatch) throw error;
      showHistoryError(error.message || "Could not load saved chat.");
    })
    .finally(() => { if (loadToken === historyLoadToken) historyLoading = false; });
}

function renderConversationList(items = conversationItems, emptyMessage = "No previous chats yet.") {
  if (!chatHistoryItems) return;
  chatHistoryItems.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "chat-history-empty";
    empty.textContent = emptyMessage;
    chatHistoryItems.appendChild(empty);
    return;
  }
  for (const item of items) {
    const conversationId = item.conversationId || item.id;
    const title = item.title || "New chat";
    const row = document.createElement("div");
    row.className = "chat-history-row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = `chat-history-item${conversationId === activeConversationId ? " active" : ""}`;
    button.dataset.conversationId = conversationId;
    button.textContent = item.snippet ? `${title} — ${item.snippet}` : title;
    button.title = item.snippet ? `${title}\n${item.snippet}` : title;
    const pinButton = document.createElement("button");
    pinButton.type = "button";
    pinButton.className = `chat-history-pin${item.pinned ? " pinned" : ""}`;
    pinButton.textContent = item.pinned ? "★" : "☆";
    pinButton.title = item.pinned ? `Unpin ${title}` : `Pin ${title}`;
    pinButton.setAttribute("aria-label", item.pinned ? `Unpin chat: ${title}` : `Pin chat: ${title}`);
    pinButton.addEventListener("click", () => setConversationPinned(conversationId, !item.pinned));
    const renameButton = document.createElement("button");
    renameButton.type = "button";
    renameButton.className = "chat-history-rename";
    renameButton.textContent = "✎";
    renameButton.title = `Rename ${title}`;
    renameButton.setAttribute("aria-label", `Rename chat: ${title}`);
    renameButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const editor = document.createElement("form");
      editor.className = "chat-history-row";
      editor.innerHTML = '<input class="chat-history-search" aria-label="Chat title" required>' +
        '<button class="chat-history-item" type="submit">Save</button>' +
        '<button class="chat-history-item" type="button">Cancel</button>';
      const [field, save, cancel] = editor.children;
      field.value = title;
      const restore = () => { editor.replaceWith(row); renameButton.focus(); };
      cancel.addEventListener("click", (e) => { e.stopPropagation(); restore(); });
      field.addEventListener("input", () => field.setCustomValidity(""));
      field.addEventListener("keydown", (e) => { if (e.key === "Escape") restore(); });
      editor.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!field.value.trim() || Array.from(field.value.trim()).length > 80) {
          field.setCustomValidity("Use between 1 and 80 characters.");
          field.reportValidity();
          return;
        }
        save.disabled = cancel.disabled = field.disabled = true;
        await renameConversation(conversationId, field.value.trim());
        save.disabled = cancel.disabled = field.disabled = false;
      });
      row.replaceWith(editor);
      field.select();
    });
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "chat-history-delete";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", "Delete chat: " + title);
    deleteButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const confirm = document.createElement("section");
      confirm.className = "chat-delete-confirm";
      confirm.setAttribute("role", "group");
      const description = document.createElement("p");
      description.textContent = "Delete “" + title + "” and its messages permanently? Separately saved facts will stay in memory.";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "chat-history-delete";
      remove.textContent = "Delete chat";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      const restore = () => { confirm.replaceWith(row); deleteButton.focus(); };
      cancel.addEventListener("click", (e) => { e.stopPropagation(); restore(); });
      confirm.addEventListener("keydown", (e) => { if (e.key === "Escape" && !cancel.disabled) restore(); });
      remove.addEventListener("click", async () => {
        remove.disabled = cancel.disabled = true;
        try {
          await deleteConversation(conversationId);
        } catch (error) {
          description.textContent = error.message || "Could not delete the chat.";
          remove.disabled = cancel.disabled = false;
        }
      });
      confirm.append(description, cancel, remove);
      row.replaceWith(confirm);
      cancel.focus();
    });
    row.append(button, pinButton, renameButton, deleteButton);
    chatHistoryItems.appendChild(row);
  }
}

async function deleteConversation(conversationId) {
  const response = await fetch("/api/conversations/" + encodeURIComponent(conversationId), {
    method: "DELETE", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { showLogin(); return; }
  if (!response.ok || !data.ok) throw new Error(data.error || "Could not delete the chat.");
  conversationSearchGeneration++;
  if (conversationSearchTimer) window.clearTimeout(conversationSearchTimer);
  if (chatHistorySearch) chatHistorySearch.value = "";
  conversationItems = conversationItems.filter(item => item.id !== conversationId);
  conversationDrafts.delete(conversationId);
  if (activeConversationId === conversationId) {
    stopSpeaking(false);
    resetConversationView();
    setActiveConversationId(conversationItems[0]?.id || "default");
    restoreConversationDraft();
    loadHistory();
  }
  renderConversationList();
}

async function setConversationPinned(conversationId, pinned) {
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/pin`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { showLogin(); return; }
    if (!response.ok) throw new Error(data.error || "Could not update the pinned chat.");
    await refreshConversationList();
    if (chatHistorySearch?.value.trim()) await searchConversations(chatHistorySearch.value);
  } catch (error) {
    addErrorMessage(error.message || "Could not update the pinned chat.");
  }
}

async function renameConversation(conversationId, title) {
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { showLogin(); return; }
    if (!response.ok) throw new Error(data.error || "Could not rename this chat.");
    await refreshConversationList();
    if (chatHistorySearch?.value.trim()) await searchConversations(chatHistorySearch.value);
  } catch (error) {
    addErrorMessage(error.message || "Could not rename this chat.");
  }
}

async function searchConversations(query) {
  const generation = ++conversationSearchGeneration;
  const trimmed = query.trim();
  if (!trimmed) {
    renderConversationList();
    return;
  }
  try {
    const response = await fetch(`/api/conversations/search?q=${encodeURIComponent(trimmed)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (response.status === 401) { showLogin(); return; }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not search previous chats.");
    if (generation === conversationSearchGeneration) {
      renderConversationList(data.results || [], "No matching chats.");
    }
  } catch (error) {
    if (generation === conversationSearchGeneration) {
      renderConversationList([], error.message || "Could not search previous chats.");
    }
  }
}

async function refreshConversationList(restore = false) {
  const request = ++conversationListRequest;
  const headers = restore ? { "X-SIA-Restore-Chat": /^[a-z0-9-]{1,64}$/i.test(activeConversationId) ? activeConversationId : "default" } : {};
  const response = await fetch("/api/conversations", { credentials: "same-origin", cache: "no-store", headers });
  if (request !== conversationListRequest) return;
  if (response.status === 401) { showLogin(); return; }
  if (!response.ok) throw new Error("Could not load previous chats.");
  const data = await response.json();
  if (request !== conversationListRequest) return;
  conversationItems = Array.isArray(data.conversations) ? data.conversations : [];
  const available = new Set(conversationItems.map(item => item.id));
  for (const id of conversationDrafts.keys()) {
    if (!available.has(id)) conversationDrafts.delete(id);
  }
  if (!conversationItems.some((item) => item.id === activeConversationId)) {
    const replacement = conversationItems[0]?.id || "default";
    if (activeConversationId !== replacement) {
      // Another tab may have deleted the open chat. Replace its view and
      // invalidate late responses before showing a different conversation.
      stopSpeaking(false);
      resetConversationView();
      setActiveConversationId(replacement);
      restoreConversationDraft();
      loadHistory(null, data.restored);
    }
  }
  renderConversationList();
  return data.restored;
}

async function initializeConversations() {
  const generation = historyGeneration;
  try {
    const restored = await refreshConversationList(true);
    if (generation !== historyGeneration) return;
    // Restoring the same conversation must not invalidate an early send.
    // A real conversation change already advances this in resetConversationView.
    loadHistory(null, restored);
  } catch (error) {
    console.warn("SIA chat history could not be loaded:", error.message);
    if (generation === historyGeneration) loadHistory();
  }
}

function rememberConversationDraft() {
  const cards = [...chatWindow.querySelectorAll(".unsent-draft")];
  const message = editingMessageId ? "" : input.value;
  const files = editingMessageId ? [] : pendingAttachedFiles;
  if (message.trim() || files.length || cards.length) {
    conversationDrafts.set(activeConversationId, {
      message, files, cards, workflow: !editingMessageId && matchingWorkflow() ? pendingWorkflow : null,
    });
  } else {
    conversationDrafts.delete(activeConversationId);
  }
}

function restoreConversationDraft() {
  const draft = conversationDrafts.get(activeConversationId);
  conversationDrafts.delete(activeConversationId);
  if (!draft) return;
  input.value = draft.message;
  pendingAttachedFiles = draft.files;
  pendingWorkflow = draft.workflow;
  renderFileChips();
  for (const card of draft.cards) chatWindow.appendChild(card);
  for (const item of draft.rejected || []) {
    keepUnsentDraft(item.message, item.files, item.workflow, activeConversationId, item.target);
  }
}

// Browser confirmation is best effort. Never interrupt sign-out or an
// account change, and do not serialize private instructions to disk.
window.addEventListener("beforeunload", event => {
  if (document.body.hidden) return;
  if (!conversationDrafts.size && !input.value.trim() && !pendingAttachedFiles.length &&
      !chatWindow.querySelector(".unsent-draft")) return;
  event.preventDefault();
  event.returnValue = true;
});

function resetConversationView() {
  conversationListRequest++;
  stopWatchingChatWork();
  resetDevicePanel();
  sendBtn.disabled = false;
  if (isLiveModeActive) closeLiveMode();
  cancelConversationInputs();
  cancelMessageEdit();
  historyGeneration += 1;
  historyLoadToken += 1;
  historyLoading = false;
  historyBefore = null;
  historyHasMore = false;
  for (const child of [...chatWindow.children]) {
    if (child !== emptyState) child.remove();
  }
  if (emptyState && !emptyState.parentElement) chatWindow.appendChild(emptyState);
}

async function selectConversation(conversationId) {
  if (!conversationItems.some((item) => item.id === conversationId) || conversationId === activeConversationId) {
    if (chatHistoryList) chatHistoryList.hidden = true;
    if (chatHistoryBtn) chatHistoryBtn.setAttribute("aria-expanded", "false");
    return;
  }
  rememberConversationDraft();
  setActiveConversationId(conversationId);
  if (chatHistoryList) chatHistoryList.hidden = true;
  if (chatHistoryBtn) chatHistoryBtn.setAttribute("aria-expanded", "false");
  resetConversationView();
  restoreConversationDraft();
  renderConversationList();
  loadHistory();
}

let liveApproval = null;

function dismissLiveApproval() {
  if (!liveApproval) return;
  const { dialog, bubble, card } = liveApproval;
  liveApproval = null;
  if (card?.parentElement === dialog) bubble.appendChild(card);
  dialog.close();
  dialog.remove();
}

function showLiveApproval(bubble, onResult) {
  const dialog = document.createElement("dialog");
  if (!dialog.showModal) {
    closeLiveMode();
    scrollToBottom();
    return null;
  }
  dialog.className = "live-approval";
  dialog.setAttribute("aria-label", "Review voice request");
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = "Return to chat";
  back.addEventListener("click", closeLiveMode);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeLiveMode();
  });
  dialog.appendChild(back);
  liveVoiceOverlay.appendChild(dialog);
  liveApproval = { dialog, bubble, onResult, card: null };
  liveStatusText.textContent = "Review your request";
  setLiveMicStatus("Listening paused until you approve or deny.");
  return liveApproval;
}

function renderChatApprovalCard(bubble, taskId, pending, review = null) {
  if (!bubble || !pending?.confirmationId || !taskId) return;
  const generation = historyGeneration;
  const conversationId = activeConversationId;
  let activeTaskId = taskId;
  bubble.querySelector(".chat-approval-card")?.remove();

  const card = document.createElement("section");
  card.className = "chat-approval-card";
  card.dataset.taskId = taskId;
  const prompt = document.createElement("p");
  prompt.textContent = confirmationDescription(pending);
  const actions = document.createElement("div");
  actions.className = "chat-approval-actions";
  card.append(prompt, actions);

  for (const approved of [true, false]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = approved ? "chat-approval-approve" : "chat-approval-deny";
    button.textContent = approved ? "Approve" : "Deny";
    button.addEventListener("click", async () => {
      if (button.disabled || generation !== historyGeneration || conversationId !== activeConversationId) return;
      actions.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      prompt.textContent = approved ? "Continuing the task…" : "Stopping the requested action…";
      const isCurrent = () => generation === historyGeneration && conversationId === activeConversationId;
      try {
        let result = await submitApprovalDecision({
          taskId: activeTaskId, confirmationId: pending.confirmationId, approved, conversationId,
        }, isCurrent, text => { prompt.textContent = text; });
        if (!isCurrent() || !result) return;
        // A restored approval may be part of a longer background plan. A
        // receipt for the decision is not the outcome of that plan.
        if (result.status === "running" && result.taskId) {
          result = await pollDeviceTask(result.taskId, {
            isCurrent,
            onUpdate: () => {},
            onWait: text => { prompt.textContent = text; },
          });
          if (!isCurrent() || !result) return;
        }
        if (result.status === "awaiting_confirmation" && result.pendingConfirmation) {
          activeTaskId = result.taskId || activeTaskId;
          card.remove();
          renderChatApprovalCard(bubble, activeTaskId, result.pendingConfirmation, review);
          return;
        }

        if (Array.isArray(result.dag?.steps)) {
          for (const step of result.dag.steps) {
            const stepElement = [...bubble.querySelectorAll(".dag-step-item")]
              .find((item) => item.dataset.stepId === String(step.id));
            if (!stepElement) continue;
            const status = ["running", "awaiting_confirmation", "completed", "failed", "pending"].includes(step.status)
              ? step.status
              : "pending";
            stepElement.className = `dag-step-item dag-step-${status}`;
            const icon = stepElement.querySelector(".dag-step-icon");
            if (icon) icon.textContent = status === "completed" ? "✅" : status === "failed" ? "❌" : status === "awaiting_confirmation" ? "⏸" : status === "pending" ? "⏳" : "⚡";
          }
        }

        const answer = result.finalAnswer || "The task ended without a confirmed result.";
        card.remove();
        addAssistantMessage(answer, { category: "device_control", modelLabel: "Device Control" }, false, [], false, null,
          { id: result.assistantMessageId, at: result.assistantMessageAt });
        refreshConversationList().catch(() => {});
        if (review && review === liveApproval) {
          dismissLiveApproval();
          review.onResult(answer);
        }
      } catch (error) {
        if (!isCurrent()) return;
        prompt.textContent = confirmationDescription(pending) + "\n\n" + (error.message || "SIA could not continue this task.");
        actions.querySelectorAll("button").forEach((item) => { item.disabled = false; });
      }
    });
    actions.appendChild(button);
  }
  if (review && review === liveApproval) {
    review.card = card;
    review.dialog.appendChild(card);
    if (!review.dialog.open) review.dialog.showModal();
    review.dialog.firstElementChild.focus();
  } else {
    bubble.appendChild(card);
  }
}

if (newChatBtn) {
  newChatBtn.addEventListener("click", async () => {
    newChatBtn.disabled = true;
    const workflows = document.getElementById("workflows-btn");
    if (workflows) workflows.disabled = true;
    const previousChat = activeConversationId;
    try {
      const response = await fetch("/api/conversations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) { showLogin(); return; }
      if (!response.ok || !data.conversation?.id) throw new Error(data.error || "Could not create a new chat.");
      // A late list response must never reset a workflow opened in the new
      // chat. Commit the ID and its view together before starting a refresh.
      if (previousChat !== activeConversationId) {
        refreshConversationList().catch(() => {});
        return;
      }
      rememberConversationDraft();
      resetConversationView();
      setActiveConversationId(data.conversation.id);
      conversationItems = [data.conversation, ...conversationItems.filter(item => item.id !== activeConversationId)];
      renderConversationList();
      loadHistory();
      input.focus();
      refreshConversationList().catch(error => console.warn("SIA chat list could not be refreshed:", error.message));
    } catch (error) {
      addErrorMessage(error.message || "Could not create a new chat.");
    } finally {
      newChatBtn.disabled = false;
      if (workflows) workflows.disabled = false;
    }
  });
}

if (chatHistoryBtn && chatHistoryList) {
  chatHistoryBtn.addEventListener("click", async () => {
    try { await refreshConversationList(); }
    catch (error) { console.warn("SIA chat history could not be refreshed:", error.message); }
    if (chatHistorySearch) {
      chatHistorySearch.value = "";
      renderConversationList();
    }
    chatHistoryList.hidden = !chatHistoryList.hidden;
    chatHistoryBtn.setAttribute("aria-expanded", String(!chatHistoryList.hidden));
    if (!chatHistoryList.hidden) chatHistorySearch?.focus();
  });
  chatHistoryList.addEventListener("click", (event) => {
    const item = event.target.closest("[data-conversation-id]");
    if (item) selectConversation(item.dataset.conversationId);
  });
  document.addEventListener("click", (event) => {
    if (!chatHistoryList.hidden && !event.target.closest(".chat-session-controls")) {
      chatHistoryList.hidden = true;
      chatHistoryBtn.setAttribute("aria-expanded", "false");
    }
  });
}

if (chatHistorySearch) {
  chatHistorySearch.addEventListener("input", () => {
    if (conversationSearchTimer) window.clearTimeout(conversationSearchTimer);
    const query = chatHistorySearch.value;
    if (!query.trim()) {
      conversationSearchGeneration += 1;
      renderConversationList();
      return;
    }
    conversationSearchTimer = window.setTimeout(() => searchConversations(query), 220);
  });
}

const CATEGORY_ICONS = {
  coding: "💻",
  coding_fast: "⚡",
  coding_python: "🐍",
  reasoning: "🧠",
  deep_thinking: "🔬",
  fast_reasoning: "🎯",
  creative: "✍️",
  creative_fast: "💡",
  research: "🌐",
  research_fast: "📰",
  vision: "👁️",
  vision_fast: "📸",
  long_context: "📚",
  fast_general: "⚡",
  ultra_fast_chat: "🚀",
  flagship_omni: "👑",
  gpt_fast: "🤖",
  data: "📊",
  device_control: "⚙️",
  open_source: "🦙",
  open_source_giant: "🗿",
  multilingual: "🌍",
  cybersecurity: "🛡️",
  witty_unfiltered: "🔥",
  math_science: "⚛️",
  finance_business: "📈",
  super_blend: "⚡",
};

let allModelsList = [];
let allCategoriesMap = {};
let activeCategoryFilter = "all";
let selectedCustomModelId = null;

function loadModels() {
  fetch("/api/models", { credentials: "same-origin", cache: "no-store" })
    .then((r) => {
      if (r.status === 401) return null;
      if (!r.ok) throw new Error("Model catalog request failed.");
      return r.json();
    })
    .then((data) => {
      if (!data) {
        const hudModels = document.getElementById("hud-models");
        if (hudModels) {
          hudModels.textContent = "Unavailable";
          hudModels.title = "The SIA model catalog could not be read.";
        }
        if (modelsCountBadge) {
          modelsCountBadge.textContent = "Catalog Unavailable";
          modelsCountBadge.title = "The SIA model catalog could not be read.";
        }
        return;
      }
      const previousOverride = overrideSelect ? overrideSelect.value : "";
      const previousLiveAgent = liveAgentSelect ? liveAgentSelect.value : "";
      allCategoriesMap = data.categories || data;
      allModelsList = data.models || [];

      const catalogAvailable = data.catalogAvailable === true;
      const totalCount = Number.isFinite(data.total) ? data.total : allModelsList.length;
      const liveTotal = Number.isFinite(data.liveTotal) ? data.liveTotal : 0;
      const curatedFallbackTotal = Number.isFinite(data.curatedFallbackTotal) ? data.curatedFallbackTotal : 0;
      const checkedAt = typeof data.catalogCheckedAt === "string" ? new Date(data.catalogCheckedAt) : null;
      const hudModels = document.getElementById("hud-models");
      if (hudModels) {
        hudModels.textContent = catalogAvailable ? `${liveTotal} LIVE` : "Unavailable";
        hudModels.title = catalogAvailable
          ? `OpenRouter confirmed ${liveTotal} models${curatedFallbackTotal ? `; ${curatedFallbackTotal} SIA-curated fallback choice${curatedFallbackTotal === 1 ? "" : "s"} are not part of that live count` : ""}. Checked ${checkedAt && Number.isFinite(checkedAt.getTime()) ? checkedAt.toLocaleString() : "time unavailable"}.`
          : `No live OpenRouter catalog was confirmed. ${totalCount} SIA catalog choice${totalCount === 1 ? "" : "s"} may be curated fallbacks.`;
      }
      if (modelsCountBadge) {
        modelsCountBadge.textContent = catalogAvailable
          ? `${liveTotal} Live${curatedFallbackTotal ? ` · ${curatedFallbackTotal} Fallback` : ""}`
          : "Live Catalog Unavailable";
        modelsCountBadge.title = hudModels?.title || "";
      }

      // Populate model overrides from the current catalog response.
      if (overrideSelect) {
        overrideSelect.innerHTML = `<option value="">Auto-route</option>`;

        const catGroup = document.createElement("optgroup");
        catGroup.label = "⚡ Specialized Superpowers (Auto)";
        Object.entries(allCategoriesMap).forEach(([category, entry]) => {
          if (category === "default") return;
          const icon = CATEGORY_ICONS[category] || "🤖";
          const opt = document.createElement("option");
          opt.value = category;
          opt.textContent = `${icon} ${entry.label}`;
          opt.title = entry.why;
          catGroup.appendChild(opt);
        });
        overrideSelect.appendChild(catGroup);

        if (allModelsList.length > 0) {
          const modelGroup = document.createElement("optgroup");
          modelGroup.label = `🌐 ${allModelsList.length} SIA model choices`;
          allModelsList.forEach((m) => {
            const opt = document.createElement("option");
            opt.value = `model:${m.id}`;
            opt.textContent = `${m.icon || "🤖"} ${m.name} (${m.context || "128k"})`;
            opt.title = m.description || m.id;
            modelGroup.appendChild(opt);
          });
          overrideSelect.appendChild(modelGroup);
        }
        if (previousOverride && Array.from(overrideSelect.options).some((option) => option.value === previousOverride)) {
          overrideSelect.value = previousOverride;
        }
      }

      // Populate liveAgentSelect with categories + all models
      if (liveAgentSelect) {
        liveAgentSelect.innerHTML = `<option value="">🤖 Auto-Route (Available Models)</option>`;
        const catGroup = document.createElement("optgroup");
        catGroup.label = "⚡ Specialized Superpowers";
        Object.entries(allCategoriesMap).forEach(([category, entry]) => {
          if (category === "default") return;
          const icon = CATEGORY_ICONS[category] || "🤖";
          const opt = document.createElement("option");
          opt.value = category;
          opt.textContent = `${icon} ${entry.label}`;
          catGroup.appendChild(opt);
        });
        liveAgentSelect.appendChild(catGroup);

        if (allModelsList.length > 0) {
          const modelGroup = document.createElement("optgroup");
          modelGroup.label = `🌐 ${allModelsList.length} SIA model choices`;
          allModelsList.forEach((m) => {
            const opt = document.createElement("option");
            opt.value = `model:${m.id}`;
            opt.textContent = `${m.icon || "🤖"} ${m.name}`;
            modelGroup.appendChild(opt);
          });
          liveAgentSelect.appendChild(modelGroup);
        }
        if (previousLiveAgent && Array.from(liveAgentSelect.options).some((option) => option.value === previousLiveAgent)) {
          liveAgentSelect.value = previousLiveAgent;
        }
      }

      renderModelCards();
    })
    .catch(() => {
      const hudModels = document.getElementById("hud-models");
      if (hudModels) {
        hudModels.textContent = "Unavailable";
        hudModels.title = "The SIA model catalog request failed; live counts are unavailable.";
      }
      if (modelsCountBadge) {
        modelsCountBadge.textContent = "Catalog Unavailable";
        modelsCountBadge.title = hudModels?.title || "The SIA model catalog request failed.";
      }
    });
}

setInterval(loadModels, 15 * 60 * 1000);

function renderModelCards() {
  if (!modelsGrid) return;
  modelsGrid.innerHTML = "";

  const query = (modelsSearchInput ? modelsSearchInput.value : "").trim().toLowerCase();

  const filtered = allModelsList.filter((m) => {
    if (activeCategoryFilter === "featured") {
      if (!m.featured) return false;
    } else if (activeCategoryFilter !== "all") {
      if (m.category !== activeCategoryFilter && m.provider !== activeCategoryFilter) {
        return false;
      }
    }

    if (query) {
      const matchText = `${m.name} ${m.id} ${m.provider} ${m.category} ${m.description || ""}`.toLowerCase();
      if (!matchText.includes(query)) return false;
    }

    return true;
  });

  if (filtered.length === 0) {
    modelsGrid.innerHTML = `
      <div class="models-empty-search">
        <p>No AI models found matching "${escapeHtml(query)}".</p>
        <p style="font-size: 12px; color: rgba(255,255,255,0.4); margin-top: 6px;">Try searching for Claude, OpenAI, DeepSeek, Llama, Mistral, Qwen, Gemini, or Grok.</p>
      </div>
    `;
    return;
  }

  filtered.forEach((m) => {
    const card = document.createElement("div");
    card.className = `model-card ${selectedCustomModelId === m.id ? "selected" : ""}`;
    card.innerHTML = `
      <div class="model-card-top">
        <div class="model-card-header">
          <span class="model-card-icon">${escapeHtml(m.icon || "🤖")}</span>
          <span class="model-card-name" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
        </div>
        <span class="model-context-badge">${escapeHtml(m.context || "128k")}</span>
      </div>
      <div class="model-card-id" title="${escapeHtml(m.id)}">${escapeHtml(m.id)}</div>
      <p class="model-card-desc">${escapeHtml(m.description || `${m.name} by ${m.provider} for advanced AI intelligence.`)}</p>
      <div class="model-card-footer">
        <span class="model-category-pill">${escapeHtml(m.category || "General")}</span>
        <button class="model-select-btn" type="button">
          ${selectedCustomModelId === m.id ? "✓ Active" : "Select"}
        </button>
      </div>
    `;

    card.addEventListener("click", () => {
      selectModel(m);
    });

    modelsGrid.appendChild(card);
  });
}

function selectModel(model) {
  selectedCustomModelId = model ? model.id : null;

  if (overrideSelect) {
    overrideSelect.value = model ? `model:${model.id}` : "";
  }
  if (liveAgentSelect) {
    liveAgentSelect.value = model ? `model:${model.id}` : "";
  }

  if (modelsBtnLabel) {
    modelsBtnLabel.textContent = model ? `${model.icon || "⚡"} ${model.name.split(" ")[0]}` : "Models";
  }

  renderModelCards();
  closeModelsModal();
}

function openModelsModal() {
  if (!modelsOverlay) return;
  modelsOverlay.hidden = false;
  refreshModelUsageSummary();
  if (modelsSearchInput) {
    modelsSearchInput.value = "";
    if (modelsClearBtn) modelsClearBtn.hidden = true;
    setTimeout(() => modelsSearchInput.focus(), 80);
  }
  renderModelCards();
}

async function refreshModelUsageSummary() {
  if (!modelUsageSummary) return;
  modelUsageSummary.textContent = "Loading AI usage totals…";
  try {
    const [response, companionResponse] = await Promise.all([
      fetch("/api/models/health", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/desktop-companion/status", { credentials: "same-origin", cache: "no-store" }).catch(() => null),
    ]);
    if (response.status === 401) {
      modelUsageSummary.textContent = "Sign in to view AI usage totals.";
      return;
    }
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not load AI usage totals.");
    const account = data.account || {};
    const hasFreeQuota = account.freeDailyRemaining !== null
      && account.freeDailyRemaining !== undefined
      && Number.isFinite(Number(account.freeDailyRemaining));
    const freeQuotaText = data.tier === "free"
      ? hasFreeQuota
        ? Number(account.freeDailyRemaining) === 0
          ? "Free daily model requests: exhausted."
          : `Free daily model requests remaining: ${Number(account.freeDailyRemaining).toLocaleString()}.`
        : "Free daily model request availability is unknown."
      : "";
    let localModelText = "Local PC model status is unavailable.";
    if (companionResponse?.ok) {
      const companion = await companionResponse.json();
      localModelText = companion.connected
        ? "Local PC companion: connected."
        : "Local PC companion: disconnected; local Ollama fallback is unavailable to this SIA session.";
    }
    const usage = data.usage || {};
    const cost = Number(usage.reportedCost);
    const costText = Number(usage.costReportedResponses) > 0 && Number.isFinite(cost)
      ? `${cost.toFixed(cost < 0.01 ? 8 : 4)} credits`
      : "not reported";
    const tokens = Number.isFinite(Number(usage.totalTokens)) ? Number(usage.totalTokens).toLocaleString() : "0";
    const responses = Number.isFinite(Number(usage.reportedResponses)) ? Number(usage.reportedResponses).toLocaleString() : "0";
    const routingMode = data.freeOnly ? "Free-only mode is on; paid model overrides are blocked." : "Paid model routing is enabled and may use credits.";
    const budget = data.dailySpendBudget || {};
    const availability = data.modelAvailability || {};
    const missingModelIds = [...new Set((availability.missing || []).map((item) => item.model).filter(Boolean))];
    const availabilityText = availability.status === "current"
      ? `${availability.checkedModelCount} configured model IDs are listed in OpenRouter's current catalog; listing does not guarantee inference availability.`
      : availability.status === "outdated"
        ? `${missingModelIds.length} configured model IDs are absent from OpenRouter's current catalog${missingModelIds.length ? `: ${missingModelIds.slice(0, 3).join(", ")}${missingModelIds.length > 3 ? ", …" : ""}` : ""}. Automatic fallbacks may apply.`
        : "Live model availability could not be checked; current availability is unknown.";
    const dailyBudgetText = data.freeOnly
      ? "Paid OpenRouter inference is disabled."
      : budget.configured && budget.available !== false && budget.remainingUsd !== null && Number.isFinite(Number(budget.remainingUsd))
        ? `Daily OpenRouter cap: $${Number(budget.limitUsd).toFixed(2)}; $${Number(budget.spentUsd).toFixed(4)} spent, $${Number(budget.reservedUsd).toFixed(4)} reserved, $${Number(budget.remainingUsd).toFixed(4)} remaining.`
        : "Paid requests are blocked until the durable daily budget database is available.";
    modelUsageSummary.textContent = `Reported AI usage since service restart: ${responses} responses · ${tokens} tokens · ${costText}. ${routingMode} ${freeQuotaText} ${localModelText} ${dailyBudgetText} ${availabilityText} Some providers may not return usage data.`;
  } catch (error) {
    modelUsageSummary.textContent = error.message || "AI usage totals are unavailable.";
  }
}

function closeModelsModal() {
  if (!modelsOverlay) return;
  modelsOverlay.hidden = true;
}

function syncMediaControls() {
  for (const control of [mediaKindSelect, mediaActionSelect, mediaRatioSelect, mediaPrompt, mediaUpload, document.getElementById("media-duration")]) {
    if (control) control.disabled = mediaJobPending;
  }
  const unsupported = mediaConfig?.freeMode && (mediaKindSelect.value !== "image" || mediaActionSelect.value !== "generate");
  mediaGenerateBtn.disabled = mediaJobPending || !mediaConfig?.configured || unsupported;
}

function updateMediaForm() {
  if (!mediaKindSelect || !mediaActionSelect) return;
  syncMediaControls();
  const kind = mediaKindSelect.value;
  const action = mediaActionSelect.value;
  const isVideo = kind === "video";
  mediaDurationField.hidden = !isVideo || action === "edit";
  if (isVideo && action === "edit") {
    mediaUpload.accept = "video/mp4,video/webm,video/quicktime";
    mediaUpload.required = true;
    mediaUploadTitle.textContent = "Video to edit (required)";
    mediaUploadHelp.textContent = "MP4, WebM, or MOV under 3.3 MB. Keep edits under 30 seconds.";
  } else {
    mediaUpload.accept = "image/png,image/jpeg,image/webp";
    mediaUpload.required = kind === "image" && action === "edit";
    mediaUploadTitle.textContent = kind === "image"
      ? action === "edit" ? "Image to edit (required)" : "Reference image (optional)"
      : "First-frame image (optional)";
    mediaUploadHelp.textContent = "PNG, JPEG, or WebP under 3.3 MB. Used to guide an edit or animate this image.";
  }
  if (mediaRatioSelect) {
    const ratios = isVideo
      ? [["1280:720", "Landscape"], ["720:1280", "Portrait"], ["960:960", "Square"]]
      : [["1920:1088", "Landscape"], ["1024:1024", "Square"], ["1088:1920", "Portrait"]];
    const prior = mediaRatioSelect.value;
    mediaRatioSelect.replaceChildren(...ratios.map(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }));
    if (ratios.some(([value]) => value === prior)) mediaRatioSelect.value = prior;
  }
  if (mediaConfig?.freeMode) {
    const unsupported = kind !== "image" || action !== "generate";
    if (mediaUploadLabel) mediaUploadLabel.hidden = true;
    if (unsupported) {
      mediaJobStatus.textContent = kind === "video"
        ? "Free mode creates new images only. Video generation is disabled; this SIA installation has no local video generator."
        : "Free mode creates new images only. Editing uploaded media is disabled; this SIA installation has no local image editor.";
    } else {
      mediaJobStatus.textContent = "Free image mode: up to 768px and rate-limited. Your prompt is sent to Pollinations.";
    }
  } else if (mediaUploadLabel) {
    mediaUploadLabel.hidden = false;
  }
}

async function mediaFileDataUrl(file) {
  if (!file) return null;
  if (file.size > 3.3 * 1024 * 1024) throw new Error("Choose a media file under 3.3 MB for this upload method.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the selected media file."));
    reader.readAsDataURL(file);
  });
}

async function refreshMediaProviderStatus() {
  const requestId = ++mediaConfigRequest;
  mediaConfig = null;
  syncMediaControls();
  mediaProviderStatus.textContent = "Checking provider…";
  try {
    const response = await fetch("/api/media/config", { credentials: "same-origin", cache: "no-store" });
    const config = await response.json();
    if (requestId !== mediaConfigRequest) return;
    if (!response.ok) throw new Error(config.error || "Could not check media setup.");
    mediaConfig = config;
    mediaProviderStatus.textContent = config.configured
      ? (config.freeMode ? "Free image mode" : `${config.provider} ready`)
      : "Provider key needed";
    mediaProviderStatus.classList.toggle("media-ready", config.configured);
    updateMediaForm();
    if (!config.freeMode || !config.configured) mediaJobStatus.textContent = config.configured
      ? "Generation may use provider credits after you press Generate."
      : "Configure a media provider on the server to enable generation.";
    return config;
  } catch (error) {
    if (requestId !== mediaConfigRequest) return;
    mediaProviderStatus.textContent = "Provider unavailable";
    mediaProviderStatus.classList.remove("media-ready");
    syncMediaControls();
    mediaJobStatus.textContent = error.message;
    return null;
  }
}

async function openMediaStudioFromIntent(intent) {
  if (!intent || !["image", "video"].includes(intent.kind) || !["generate", "edit"].includes(intent.action)) return;
  // Media tasks launched from Device Control should leave the device panel
  // and show their result in the same tab instead of hiding it behind a modal.
  closeDevicePanel();
  mediaOverlay.hidden = false;
  if (mediaJobPending) return;
  mediaKindSelect.value = intent.kind;
  mediaActionSelect.value = intent.action;
  mediaUpload.value = "";
  updateMediaForm();
  mediaPrompt.value = String(intent.prompt || "").slice(0, 1000);
  mediaResult.hidden = true;
  const statusRequest = refreshMediaProviderStatus();
  const requestId = mediaConfigRequest;
  setTimeout(() => mediaPrompt.focus(), 30);
  await statusRequest;
  if (requestId !== mediaConfigRequest || mediaJobPending) return;
  if (intent.error) {
    mediaJobStatus.textContent = String(intent.error);
    return;
  }
  if (intent.taskId && intent.ready === true) {
    showMediaOutput(intent.taskId, intent.kind);
    mediaJobStatus.textContent = intent.free
      ? "Your image is ready. View it here or download a copy."
      : "Your media result is ready. View it here or download a copy.";
  }
}

function showMediaOutput(taskId, kind) {
  const url = `/api/media/tasks/${encodeURIComponent(taskId)}/download`;
  mediaResult.replaceChildren();
  let preview;
  if (kind === "video") {
    preview = document.createElement("video");
    preview.controls = true;
    preview.preload = "metadata";
  } else {
    preview = document.createElement("img");
    preview.alt = "SIA generated image";
  }
  preview.addEventListener("error", () => {
    if (!mediaResult.contains(preview) || mediaResult.hidden) return;
    mediaJobStatus.textContent = "SIA received the media result, but could not load its preview. Try downloading it or generate it again.";
  }, { once: true });
  preview.src = url;
  const download = document.createElement("a");
  download.href = url;
  download.textContent = "Download result";
  download.setAttribute("download", `sia-${kind}-${taskId}`);
  mediaResult.append(preview, download);
  mediaResult.hidden = false;
}

async function pollMediaTask(taskId) {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5500));
    const response = await fetch(`/api/media/tasks/${encodeURIComponent(taskId)}`, {
      credentials: "same-origin", cache: "no-store",
    });
    const task = await response.json();
    if (!response.ok) throw new Error(task.error || "Could not check media generation status.");
    mediaJobStatus.textContent = task.progress == null
      ? `Working… ${task.status.toLowerCase()}`
      : `Working… ${Math.round(task.progress)}%`;
    if (task.ready) {
      showMediaOutput(taskId, task.kind);
      mediaJobStatus.textContent = "Your result is ready. Download it to keep a copy.";
      return;
    }
    if (task.failed) throw new Error(task.error || "The media generation did not complete.");
  }
  throw new Error("This task is still processing. Reopen the studio and check again shortly.");
}

if (mediaStudioBtn && mediaOverlay) {
  mediaStudioBtn.addEventListener("click", () => {
    mediaOverlay.hidden = false;
    if (mediaJobPending) return;
    updateMediaForm();
    refreshMediaProviderStatus();
    mediaPrompt.focus();
  });
  mediaCloseBtn.addEventListener("click", () => { mediaOverlay.hidden = true; });
  mediaOverlay.addEventListener("click", (event) => {
    if (event.target === mediaOverlay) mediaOverlay.hidden = true;
  });
  mediaKindSelect.addEventListener("change", updateMediaForm);
  mediaActionSelect.addEventListener("change", updateMediaForm);
  mediaGenerateBtn.addEventListener("click", async () => {
    if (mediaGenerateBtn.disabled) return;
    const kind = mediaKindSelect.value;
    const action = mediaActionSelect.value;
    const file = mediaConfig?.freeMode ? null : mediaUpload.files?.[0] || null;
    if (!mediaPrompt.value.trim()) {
      mediaJobStatus.textContent = "Describe what you want SIA to create or change.";
      mediaPrompt.focus();
      return;
    }
    if ((action === "edit" || (kind === "video" && file)) && !file) {
      mediaJobStatus.textContent = "Choose the source media first.";
      return;
    }
    mediaJobPending = true;
    syncMediaControls();
    mediaResult.hidden = true;
    mediaJobStatus.textContent = "Preparing your request…";
    try {
      const fileData = await mediaFileDataUrl(file);
      const payload = {
        kind,
        action,
        prompt: mediaPrompt.value,
        ratio: mediaRatioSelect.value,
        duration: Number(document.getElementById("media-duration").value),
      };
      if (fileData && file.type.startsWith("video/")) payload.videoDataUrl = fileData;
      else if (fileData) payload.imageDataUrl = fileData;
      const response = await fetch("/api/media/generate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not start media generation.");
      if (result.ready) {
        showMediaOutput(result.id, kind);
        mediaJobStatus.textContent = "Your image is ready. Download a copy to keep it.";
        return;
      }
      mediaJobStatus.textContent = "Request accepted. Waiting for your result…";
      await pollMediaTask(result.id);
    } catch (error) {
      mediaJobStatus.textContent = error.message;
    } finally {
      mediaJobPending = false;
      syncMediaControls();
    }
  });
}

if (modelsCatalogBtn) {
  modelsCatalogBtn.addEventListener("click", openModelsModal);
}
if (modelsCloseBtn) {
  modelsCloseBtn.addEventListener("click", closeModelsModal);
}
if (modelsOverlay) {
  modelsOverlay.addEventListener("click", (e) => {
    if (e.target === modelsOverlay) closeModelsModal();
  });
}

if (modelsSearchInput) {
  modelsSearchInput.addEventListener("input", () => {
    if (modelsClearBtn) modelsClearBtn.hidden = !modelsSearchInput.value;
    renderModelCards();
  });
}

if (modelsClearBtn) {
  modelsClearBtn.addEventListener("click", () => {
    modelsSearchInput.value = "";
    modelsClearBtn.hidden = true;
    modelsSearchInput.focus();
    renderModelCards();
  });
}

if (modelsFilterTabs) {
  modelsFilterTabs.addEventListener("click", (e) => {
    const tab = e.target.closest(".filter-tab");
    if (!tab) return;
    modelsFilterTabs.querySelectorAll(".filter-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    activeCategoryFilter = tab.dataset.category || "all";
    renderModelCards();
  });
}

function scrollToBottom() {
  chatWindow.scrollTop = chatWindow.scrollHeight;
}

function cancelMessageEdit(clearInput = true) {
  if (editingMessageElement) {
    editingMessageElement.classList.remove("editing");
    const button = editingMessageElement.querySelector(".edit-message-btn");
    if (button) button.textContent = "Edit & resend";
  }
  editingMessageId = null;
  editingConversationId = null;
  editingMessageElement = null;
  if (clearInput) input.value = "";
}

function beginMessageEdit(element, messageId) {
  if (sendBtn.disabled) return;
  if (editingMessageId === messageId) {
    cancelMessageEdit();
    return;
  }
  if (!editingMessageId && (input.value.trim() || pendingAttachedFiles.length)) {
    // Keep the current draft available for review. Its files and workflow
    // must not become part of the edit.
    keepUnsentDraft(input.value, pendingAttachedFiles, matchingWorkflow());
    pendingAttachedFiles = [];
    pendingWorkflow = null;
    renderFileChips();
  }
  cancelMessageEdit(false);
  const text = element.querySelector(".bubble")?.textContent || "";
  editingMessageId = messageId;
  editingConversationId = activeConversationId;
  editingMessageElement = element;
  element.classList.add("editing");
  const button = element.querySelector(".edit-message-btn");
  if (button) button.textContent = "Cancel edit";
  input.value = text;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// Keep the clock outside the bubble so editing, copying and reading aloud
// use just the message. Saved chats with no timestamp must not look new.
const messageClock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const messageDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const messageYearDate = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const fullMessageTime = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" });

function setMessageTime(el, at = Date.now()) {
  if (at == null || at === "") return;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return;
  const today = new Date();
  const calendar = date.getFullYear() === today.getFullYear() ? messageDate : messageYearDate;
  const prefix = date.toDateString() === today.toDateString() ? "" : calendar.format(date) + " · ";
  let time = el.querySelector(".message-time");
  if (!time) {
    time = document.createElement("time");
    time.className = "message-time";
    const footer = el.querySelector(".message-footer");
    if (footer) footer.prepend(time);
    else el.appendChild(time);
  }
  time.dateTime = date.toISOString();
  time.textContent = prefix + messageClock.format(date);
  time.title = fullMessageTime.format(date);
  time.setAttribute("aria-label", time.title);
}

function addUserMessage(text, { id = null, editable = false, at, target = chatWindow } = {}) {
  if (emptyState && emptyState.parentElement) {
    emptyState.remove();
  }
  const el = document.createElement("div");
  el.className = "msg user";
  if (id) el.dataset.messageId = id;
  el.innerHTML = `<div class="bubble"></div><div class="message-footer"></div>`;
  el.querySelector(".bubble").textContent = text;
  setMessageTime(el, at);
  if (id && editable) enableMessageEdit(el, id);
  target.appendChild(el);
  if (target === chatWindow) scrollToBottom();
  return el;
}

function enableMessageEdit(el, id) {
  if (!id || el.querySelector(".edit-message-btn")) return;
  el.dataset.messageId = id;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "edit-message-btn";
  button.textContent = "Edit & resend";
  button.setAttribute("aria-label", "Edit and resend this message");
  button.addEventListener("click", () => beginMessageEdit(el, id));
  el.querySelector(".message-footer").appendChild(button);
}

function addThinking() {
  const el = document.createElement("div");
  el.className = "msg assistant thinking-wrap";
  el.innerHTML = `<div class="thinking"><span>routing</span><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>`;
  chatWindow.appendChild(el);
  scrollToBottom();
  return el;
}

// -------------------------------------------------------------
// Voice Output Engine (Browser TTS + ElevenLabs Neural AI)
// -------------------------------------------------------------
let autoVoiceEnabled = savedVoiceProfileVersion === VOICE_PROFILE_VERSION
  ? readPreference("sia_voice_mode") !== "false"
  : true;
if (savedVoiceProfileVersion !== VOICE_PROFILE_VERSION) {
  savePreference(VOICE_PROFILE_VERSION_KEY, VOICE_PROFILE_VERSION);
}
let activeSpeakerBtn = null;
let speechQueue = [];
let isPlayingQueue = false;
let ttsHeartbeat = null;
let onSpeechFinishedCallback = null;
let currentAudioElement = null;
let currentAudioObjectUrl = null;
let currentTtsRequestId = 0;
let currentTtsAbortController = null;
const TTS_REQUEST_TIMEOUT_MS = 15_000;

function updateVoiceToggleUI() {
  if (!voiceToggleBtn) return;
  if (autoVoiceEnabled) {
    voiceToggleBtn.classList.add("active");
    voiceToggleBtn.querySelector(".voice-toggle-label").textContent = "Voice Output: ON";
  } else {
    voiceToggleBtn.classList.remove("active");
    voiceToggleBtn.querySelector(".voice-toggle-label").textContent = "Voice Output";
  }
}
updateVoiceToggleUI();

if (voiceToggleBtn) {
  voiceToggleBtn.addEventListener("click", () => {
    autoVoiceEnabled = !autoVoiceEnabled;
    savePreference("sia_voice_mode", autoVoiceEnabled);
    updateVoiceToggleUI();
    if (!autoVoiceEnabled) {
      stopSpeaking(false);
    }
  });
}

// Speed button click handler
if (liveSpeedBtn) {
  liveSpeedBtn.addEventListener("click", () => {
    const idx = SPEECH_RATES.indexOf(currentSpeechRate);
    const nextIdx = (idx + 1) % SPEECH_RATES.length;
    currentSpeechRate = SPEECH_RATES[nextIdx];
    liveSpeedBtn.textContent = `${currentSpeechRate}x`;
    playChime("start");
  });
}

function cleanTextForSpeech(text) {
  if (!text) return "";
  return text
    .replace(/```[\s\S]*?```/g, " [Code block omitted] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_~`>]/g, "")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/\s+/g, " ")
    .trim();
}

function splitIntoChunks(text, maxLen = 140) {
  const sentences = text.match(/[^.!?\n]+[.!?\n]+/g) || [text];
  const chunks = [];

  for (let sentence of sentences) {
    sentence = sentence.trim();
    if (!sentence) continue;
    if (sentence.length <= maxLen) {
      chunks.push(sentence);
    } else {
      const parts = sentence.split(/([,;:]|\s{2,})/);
      let cur = "";
      for (let part of parts) {
        if ((cur + part).length > maxLen && cur.length > 0) {
          chunks.push(cur.trim());
          cur = part;
        } else {
          cur += part;
        }
      }
      if (cur.trim()) chunks.push(cur.trim());
    }
  }
  return chunks.length > 0 ? chunks : [text];
}

function getSpeakerIcon(isSpeaking) {
  if (isSpeaking) {
    return `
      <div class="audio-bars">
        <span></span><span></span><span></span>
      </div>
      <span>Stop</span>
    `;
  }
  return `
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
    </svg>
    <span>Listen</span>
  `;
}

function attachResponseCopyButton(button, readText) {
  if (!button) return;
  button.addEventListener("click", async () => {
    const text = String(typeof readText === "function" ? readText() : "");
    if (!text) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
      await navigator.clipboard.writeText(text);
      button.textContent = "✓ Copied";
      button.title = "Response copied to clipboard";
      button.setAttribute("aria-label", "Response copied to clipboard");
      button.classList.add("copied");
    } catch (error) {
      button.textContent = "Copy failed";
      button.title = error.message || "Could not copy response";
      button.setAttribute("aria-label", "Could not copy response");
      button.classList.remove("copied");
    }
    window.setTimeout(() => {
      button.textContent = "⧉ Copy";
      button.title = "Copy response";
      button.setAttribute("aria-label", "Copy response");
      button.classList.remove("copied");
    }, 1800);
  });
}

function releaseCurrentAudio() {
  const audio = currentAudioElement;
  currentAudioElement = null;
  const objectUrl = currentAudioObjectUrl;
  currentAudioObjectUrl = null;
  SiaVoiceActivity.releaseAudioResource(audio, objectUrl, URL);
}

function stopSpeaking(triggerCallback = false) {
  // Invalidate a provider request that is still pending so it cannot start
  // speaking after the user stops or replaces the current reply.
  if (!triggerCallback) {
    currentTtsRequestId += 1;
    currentTtsAbortController?.abort();
    currentTtsAbortController = null;
  }
  speechQueue = [];
  isPlayingQueue = false;
  if (ttsHeartbeat) {
    clearInterval(ttsHeartbeat);
    ttsHeartbeat = null;
  }
  releaseCurrentAudio();
  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (_) { }
  }
  if (activeSpeakerBtn) {
    activeSpeakerBtn.classList.remove("speaking");
    activeSpeakerBtn.innerHTML = getSpeakerIcon(false);
    activeSpeakerBtn.title = "Read aloud";
    activeSpeakerBtn = null;
  }
  const cb = onSpeechFinishedCallback;
  onSpeechFinishedCallback = null;
  if (triggerCallback && cb) {
    cb();
  }
}

// Prefer the selected locale and voice labels exposed by this browser.
// Let the speech engine choose if it has no matching language installed.
function selectSpeechVoice(voices, language) {
  const locale = language.toLowerCase().replace("_", "-");
  const base = locale.split("-")[0];
  let best;
  let bestScore = -1;
  for (const voice of voices) {
    const tag = String(voice.lang || "").toLowerCase().replace("_", "-");
    if (tag.split("-")[0] !== base) continue;
    const score = (tag === locale ? 8 : 0) +
      (/\b(female|woman|neerja|swara|heera|zira|aria|jenny|samantha)\b/i.test(voice.name) ? 4 : 0) +
      (/\b(natural|premium|enhanced)\b/i.test(voice.name) ? 2 : 0) + (voice.default ? 1 : 0);
    if (score > bestScore) { best = voice; bestScore = score; }
  }
  return best;
}

// Streaming Sentence-Level TTS Queue
function enqueueStreamChunk(sentence, btnElement) {
  if (!window.speechSynthesis || typeof SpeechSynthesisUtterance !== "function") return;
  const cleaned = cleanTextForSpeech(sentence);
  if (!cleaned || cleaned.length < 2) return;
  speechQueue.push(cleaned);
  if (!isPlayingQueue) {
    isPlayingQueue = true;
    if (btnElement) {
      btnElement.classList.add("speaking");
      btnElement.innerHTML = getSpeakerIcon(true);
      btnElement.title = "Speaking... Click to stop";
      activeSpeakerBtn = btnElement;
    }
    playNextChunk(btnElement);
  }
}

function playNextChunk(btnElement) {
  if (!isPlayingQueue || speechQueue.length === 0) {
    stopSpeaking(true);
    return;
  }

  const chunk = speechQueue.shift();
  const requestId = currentTtsRequestId;
  const utterance = new SpeechSynthesisUtterance(chunk);

  const voices = window.speechSynthesis.getVoices();
  const language = liveRecognitionLanguageSelect?.value || "en-IN";
  const selected = selectSpeechVoice(voices, language);
  utterance.lang = selected?.lang || language;
  if (selected) utterance.voice = selected;
  utterance.rate = currentSpeechRate;
  utterance.pitch = 1.0;

  utterance.onend = () => {
    if (requestId === currentTtsRequestId && isPlayingQueue) {
      playNextChunk(btnElement);
    }
  };

  utterance.onerror = (e) => {
    if (requestId !== currentTtsRequestId) return;
    if (e.error !== "canceled" && e.error !== "interrupted") {
      if (isPlayingQueue) {
        playNextChunk(btnElement);
      }
    }
  };

  if (window.speechSynthesis.paused) {
    window.speechSynthesis.resume();
  }

  window.speechSynthesis.speak(utterance);
}

// Speak text using either ElevenLabs Neural Voice or Browser TTS
async function speakText(text, btnElement = null, onFinish = null) {
  stopSpeaking(false);
  const requestId = currentTtsRequestId;
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) {
    if (onFinish) onFinish();
    return;
  }

  onSpeechFinishedCallback = onFinish;
  isPlayingQueue = true;

  let fallbackStarted = false;
  const startBrowserFallback = () => {
    if (fallbackStarted || requestId !== currentTtsRequestId) return;
    fallbackStarted = true;
    releaseCurrentAudio();
    setVoiceEngine("browser");
    fallbackToBrowserSpeech(cleaned, btnElement, requestId);
  };

  if (btnElement) {
    activeSpeakerBtn = btnElement;
    btnElement.classList.add("speaking");
    btnElement.innerHTML = getSpeakerIcon(true);
    btnElement.title = "Stop reading";
  }

  // 1. Try ElevenLabs Neural Voice if enabled
  if (currentVoiceEngine === "elevenlabs") {
    let ttsController = null;
    let ttsTimeoutId = null;
    try {
      ttsController = new AbortController();
      currentTtsAbortController = ttsController;
      ttsTimeoutId = window.setTimeout(() => ttsController.abort(), TTS_REQUEST_TIMEOUT_MS);
      const res = await fetch("/api/tts", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        signal: ttsController.signal,
        body: JSON.stringify({
          text: cleaned,
          voiceId: currentNeuralVoiceId,
        }),
      });

      if (requestId !== currentTtsRequestId) return;

      if (res.ok) {
        const audioBlob = await res.blob();
        if (requestId !== currentTtsRequestId) return;
        if (ttsTimeoutId !== null) {
          window.clearTimeout(ttsTimeoutId);
          ttsTimeoutId = null;
        }
        if (currentTtsAbortController === ttsController) currentTtsAbortController = null;
        const audioUrl = URL.createObjectURL(audioBlob);
        currentAudioObjectUrl = audioUrl;
        const audio = new Audio(audioUrl);
        currentAudioElement = audio;
        audio.playbackRate = currentSpeechRate;

        audio.onended = () => {
          if (requestId === currentTtsRequestId) stopSpeaking(true);
        };
        audio.onerror = () => {
          if (requestId === currentTtsRequestId) startBrowserFallback();
        };

        await audio.play();
        if (requestId !== currentTtsRequestId) return;
        return;
      } else {
        console.warn("ElevenLabs quota was exceeded or unavailable; switching to browser speech synthesis.");
        startBrowserFallback();
      }
    } catch (err) {
      if (requestId !== currentTtsRequestId) return;
      console.warn("ElevenLabs request failed, switching to browser voice:", err);
      startBrowserFallback();
    } finally {
      if (ttsTimeoutId !== null) window.clearTimeout(ttsTimeoutId);
      if (currentTtsAbortController === ttsController) currentTtsAbortController = null;
    }
    return;
  }

  // 2. Fallback to Browser Speech Synthesis
  fallbackToBrowserSpeech(cleaned, btnElement, requestId);
}

function fallbackToBrowserSpeech(cleaned, btnElement, requestId = currentTtsRequestId) {
  if (requestId !== currentTtsRequestId) return;
  if (!("speechSynthesis" in window)) {
    stopSpeaking(true);
    return;
  }

  speechQueue = splitIntoChunks(cleaned);

  if (!ttsHeartbeat) {
    ttsHeartbeat = setInterval(() => {
      if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    }, 8000);
  }

  playNextChunk(btnElement);
}

if ("speechSynthesis" in window) {
  window.speechSynthesis.getVoices();
  if (window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = () => {
      window.speechSynthesis.getVoices();
    };
  }
}

// -------------------------------------------------------------
// Browser-independent voice capture for chat and Device Control
// -------------------------------------------------------------
let activeVoiceCapture = null;
let inputScope = {};

function cancelConversationInputs() {
  inputScope = {};
  pendingAttachedFiles = [];
  renderFileChips();
  cancelVoiceCapture();
  if (typeof resetWorkflowDraft === "function") resetWorkflowDraft();
}

function releaseVoiceCapture(capture) {
  if (capture.timer) window.clearTimeout(capture.timer);
  if (capture.vadTimer) window.clearInterval(capture.vadTimer);
  capture.timer = capture.vadTimer = null;
  if (capture.vadContext && capture.vadContext.state !== "closed") capture.vadContext.close().catch(() => {});
  capture.vadContext = null;
  capture.stream?.getTracks().forEach(track => track.stop());
  capture.stream = null;
}

function cancelVoiceCapture(onlyButton = null) {
  const capture = activeVoiceCapture;
  if (!capture || (onlyButton && onlyButton !== capture.button)) return;
  activeVoiceCapture = null;
  capture.transcription?.abort();
  if (capture.recorder) stopVoiceCapture(capture, "cancel");
  releaseVoiceCapture(capture);
  setVoiceCaptureStatus(capture.button, "idle");
}
const defaultMicPlaceholder = input ? input.placeholder : "";

function voiceErrorMessage(error) {
  if (error?.name === "OverconstrainedError" || (error?.name === "NotFoundError" && SiaVoiceActivity.selectedMicrophone())) {
    return "The selected microphone is unavailable. Open Check mic and choose an available input or Browser default.";
  }
  if (error && error.name === "NotAllowedError") return "Microphone blocked. Allow microphone access for this SIA site in browser settings, then try again.";
  if (error && error.name === "NotFoundError") return "No microphone was found. Connect a microphone and try again.";
  if (error && error.name === "NotReadableError") return "The microphone is busy in another app. Close the other app and try again.";
  return error && error.message ? error.message : "Microphone could not start. Check browser permissions and try again.";
}

function setVoiceCaptureStatus(button, state, message) {
  if (!button) return;
  const recording = state === "recording";
  button.classList.toggle("listening", recording);
  button.setAttribute("aria-pressed", String(recording));
  button.disabled = state === "transcribing";
  button.title = message || (recording ? "Listening… SIA will transcribe after you finish speaking" : "Record a voice instruction");
  const panel = document.getElementById(button === micBtn ? "chat-voice-status" : "device-voice-status");
  if (panel) {
    panel.hidden = state === "idle";
    panel.querySelector("[role=status]").textContent = message || "";
    panel.querySelector("button").textContent = state === "transcribing" ? "Cancel transcription" : "Cancel recording";
  }
  if (button === micBtn && input) {
    input.placeholder = state === "recording" ? "Listening… pause when you finish; SIA will transcribe automatically" :
      state === "transcribing" ? "Transcribing your voice…" : defaultMicPlaceholder;
  }
}

function showVoiceCaptureError(button, error) {
  const message = voiceErrorMessage(error);
  setVoiceCaptureStatus(button, "idle", message);
  if (button && button.id === "device-mic-btn" && typeof deviceLogLine === "function") {
    deviceLogLine(message, "error");
  } else if (input) {
    input.placeholder = message;
    window.setTimeout(() => {
      if (input && input.placeholder === message) input.placeholder = defaultMicPlaceholder;
    }, 7000);
  }
}

function isSiaSpeaking() {
  const browserSpeech = "speechSynthesis" in window && window.speechSynthesis.speaking;
  const neuralSpeech = currentAudioElement && !currentAudioElement.paused && !currentAudioElement.ended;
  const liveSpeech = isLiveModeActive && liveState === "SPEAKING";
  return Boolean(browserSpeech || neuralSpeech || liveSpeech);
}

function stopVoiceCapture(capture, reason) {
  if (!capture || capture.recorder.state === "inactive") return;
  capture.stopReason = reason || "manual";
  if (capture.vadTimer) {
    window.clearInterval(capture.vadTimer);
    capture.vadTimer = null;
  }
  if (capture.stopReason === "silence") {
    setVoiceCaptureStatus(capture.button, "recording", "Speech finished. Transcribing…");
  } else if (capture.stopReason === "no-speech") {
    capture.noSpeech = true;
  } else if (capture.stopReason === "limit") {
    capture.failure = "Recording reached one minute. Please repeat the task in shorter parts.";
  }
  try { capture.recorder.stop(); } catch {
    capture.transcription?.abort();
    releaseVoiceCapture(capture);
    if (activeVoiceCapture === capture) {
      activeVoiceCapture = null;
      showVoiceCaptureError(capture.button, new Error("Recording stopped unexpectedly. Please repeat the task."));
    }
  }
}

async function startVoiceActivityDetection(capture) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return false;
  try {
    const context = capture.vadContext || new AudioContextClass();
    capture.vadContext = context;
    if (context.state === "suspended") await context.resume();
    if (activeVoiceCapture !== capture || capture.recorder.state === "inactive") return false;
    const analyser = context.createAnalyser();
    // Poll every 25 ms with overlapping windows of at least 30 ms. At
    // 48 kHz a 2048-sample window covers just 43 ms of the old 100 ms poll.
    const windowSamples = (context.sampleRate || 48000) * 0.030;
    analyser.fftSize = Math.min(32768, Math.max(32, 2 ** Math.ceil(Math.log2(windowSamples))));
    analyser.smoothingTimeConstant = 0;
    context.createMediaStreamSource(capture.stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    capture.speechStarted = false;
    capture.voiceFrames = 0;
    capture.startedAt = Date.now();
    capture.lastVoiceAt = 0;
    capture.noiseFloor = 0.003;
    capture.vadTimer = window.setInterval(() => {
      if (capture.recorder.state === "inactive") return;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (let i = 0; i < samples.length; i += 1) energy += samples[i] * samples[i];
      const rms = Math.sqrt(energy / samples.length);
      const elapsed = Date.now() - capture.startedAt;
      if (elapsed < 600) {
        capture.noiseFloor = SiaVoiceActivity.updateNoiseFloor(capture.noiseFloor, rms, elapsed);
      }
      const stopReason = SiaVoiceActivity.updateCaptureFrame(capture, rms, elapsed, Date.now());
      if (capture.speechStarted && capture.pc && !capture.pcReady) SiaVoiceActivity.startPcPreparation(capture);
      if (stopReason) stopVoiceCapture(capture, stopReason);
    }, 25);
    return true;
  } catch (error) {
    console.warn("[SIA Voice] Automatic silence detection unavailable:", error.message);
    if (capture.vadContext && capture.vadContext.state !== "closed") capture.vadContext.close().catch(() => {});
    capture.vadContext = null;
    return false;
  }
}

const dictationSource = document.getElementById("dictation-source");
if (dictationSource) {
  const syncDictationMode = () => {
    const pc = SiaVoiceActivity.usesPcDictation();
    document.getElementById("dictation-note").hidden = !pc;
    if (liveRecognitionLanguageSelect) liveRecognitionLanguageSelect.hidden = pc;
  };
  try {
    if (readPreference("siaDictationSource") === "pc") dictationSource.value = "pc";
  } catch (_) { }
  syncDictationMode();
  dictationSource.addEventListener("change", () => {
    cancelVoiceCapture();
    syncDictationMode();
    try { savePreference("siaDictationSource", dictationSource.value); } catch (_) { }
  });
}

async function toggleVoiceCapture(button, onTranscript) {
  if (!button) return;
  if (activeVoiceCapture) {
    if (activeVoiceCapture.button !== button) {
      showVoiceCaptureError(button, new Error("Finish the current recording first."));
      return;
    }
    if (!activeVoiceCapture.recorder) cancelVoiceCapture(button);
    else stopVoiceCapture(activeVoiceCapture, "manual");
    return;
  }
  if (isLiveModeActive) {
    showVoiceCaptureError(button, new Error("Close Live Voice before recording a separate task."));
    return;
  }
  if (isSiaSpeaking()) {
    showVoiceCaptureError(button, new Error("Sia is speaking. Wait for her to finish or interrupt Live Voice before recording."));
    return;
  }
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
    showVoiceCaptureError(button, new Error("Voice recording requires a secure HTTPS page and a browser with audio recording support."));
    return;
  }
  // Own the request from permission prompt through transcription. Another
  // recording can use the same button after a panel change, so compare identity.
  const capture = { button, chunks: [], failure: null, scope: inputScope, pc: SiaVoiceActivity.usesPcDictation() };
  activeVoiceCapture = capture;
  setVoiceCaptureStatus(button, "starting", "Starting the microphone. Wait for Listening before speaking.");
  try {
    // Initialize the meter during the click, before microphone data can
    // arrive. No input is connected until the browser grants access.
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      try { capture.vadContext = new AudioContextClass(); } catch { /* retry after permission */ }
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: SiaVoiceActivity.recordingConstraints(capture.pc) });
    if (activeVoiceCapture !== capture) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    capture.stream = stream;
    const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    const mimeType = preferredTypes.find((type) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(type));
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    capture.recorder = recorder;
    const failed = () => {
      if (activeVoiceCapture !== capture) return;
      capture.failure = "Recording was interrupted. Please repeat the complete task.";
      stopVoiceCapture(capture, "error");
    };
    recorder.addEventListener("error", failed, { once: true });
    stream.getTracks().forEach(track => track.addEventListener?.("ended", failed, { once: true }));
    recorder.addEventListener("dataavailable", (event) => {
      if (activeVoiceCapture === capture && event.data?.size) capture.chunks.push(event.data);
    });
    recorder.addEventListener("stop", async () => {
      // An unplug can deliver MediaRecorder.stop before the track's ended
      // event. Check before releasing the tracks ourselves.
      if (capture.stream?.getAudioTracks?.().some(track => track.readyState === "ended")) {
        capture.failure = "Microphone disconnected. The unfinished request was discarded.";
      }
      releaseVoiceCapture(capture);
      if (activeVoiceCapture !== capture) return;
      const recovering = Boolean(capture.pc && capture.noSpeech && capture.chunks.length);
      if (capture.failure || (!recovering && (capture.noSpeech || capture.speechStarted === false))) {
        capture.transcription?.abort();
        activeVoiceCapture = null;
        showVoiceCaptureError(button, new Error(capture.failure || "SIA did not hear speech. Try again closer to your microphone."));
        return;
      }
      setVoiceCaptureStatus(button, "transcribing", "Transcribing…");
      const transcription = capture.transcription ??= new AbortController();
      let deadline, connectionId, transcript, needsReview = false;
      try {
        let audio = new Blob(capture.chunks, { type: recorder.mimeType || "audio/webm" });
        if (!audio.size) throw new Error("No audio was captured. Try again and speak after recording starts.");
        if (capture.pc) {
          setVoiceCaptureStatus(button, "transcribing", recovering
            ? "Checking for missed speech in this browser…"
            : "Waiting for Windows speech. Your recording is still in this browser.");
          const prepared = await SiaVoiceActivity.preparePcRecording(audio, transcription, recovering, capture.pcReady);
          if (activeVoiceCapture !== capture || transcription.signal.aborted) return;
          audio = prepared.pcm;
          connectionId = prepared.connectionId;
          setVoiceCaptureStatus(button, "transcribing", "Transcribing on your PC…");
        }
        deadline = window.setTimeout(() => transcription.abort(new Error("Speech transcription timed out. Please try again.")), 60_000);
        const response = await fetch(capture.pc ? "/api/voice/transcribe/pc" : "/api/voice/transcribe", {
          method: "POST",
          credentials: "same-origin",
          signal: transcription.signal,
          headers: {
            ...(capture.pc ? { "X-SIA-Dictation-Connection": connectionId } : {}),
            "Content-Type": audio.type || "audio/webm",
            "X-SIA-Transcription-Language": SiaVoiceActivity.getTranscriptionLanguageCode(
              liveRecognitionLanguageSelect?.value, navigator.language,
            ),
          },
          body: audio
        });
        const result = await response.json().catch(() => ({}));
        if (activeVoiceCapture !== capture) return;
        transcription.signal.throwIfAborted();
        if (response.status === 401) { showLogin(); throw new Error("Sign in to SIA before using voice input."); }
        if (!response.ok) throw new Error(result.error || "SIA could not transcribe that recording.");
        transcript = String(result.text || "").trim();
        needsReview = recovering || (capture.pc && result.needsReview !== false);
        if (!transcript) throw new Error("SIA did not hear any words. Try again closer to your microphone.");
      } catch (error) {
        if (activeVoiceCapture !== capture) return;
        activeVoiceCapture = null;
        if (error?.authRequired) return showLogin();
        showVoiceCaptureError(button, transcription.signal.reason || error);
        return;
      } finally {
        window.clearTimeout(deadline);
        if (!transcript && !transcription.signal.aborted) transcription.abort();
      }
      activeVoiceCapture = null;
      setVoiceCaptureStatus(button, "idle");
      try {
        if (needsReview) {
          const field = button === deviceMicBtn ? deviceInstruction : input;
          field.value = [field.value.trim(), transcript].filter(Boolean).join(" ");
          field.focus();
          const message = recovering
            ? "I recovered speech the meter missed. Check the words before you submit. No task has started."
            : "Windows was unsure. Check the words before you submit. No task has started.";
          if (button === deviceMicBtn) deviceLogLine(message, "info");
          else addErrorMessage(message);
          return;
        }
        await onTranscript(transcript);
      } catch (error) {
        if (capture.scope === inputScope && !activeVoiceCapture) showVoiceCaptureError(button, error);
      } finally {
        if (button === deviceMicBtn && deviceRunBtn.disabled) button.disabled = true;
      }
    }, { once: true });
    recorder.start();
    capture.timer = window.setTimeout(() => stopVoiceCapture(capture, "limit"), 60000);
    const automaticStop = await startVoiceActivityDetection(capture);
    if (activeVoiceCapture !== capture || recorder.state === "inactive") return;
    setVoiceCaptureStatus(button, "recording", automaticStop
      ? "Listening… pause when you finish; SIA will transcribe automatically"
      : "Listening… automatic stop is unavailable; click the mic to finish");
  } catch (error) {
    if (activeVoiceCapture !== capture) return;
    cancelVoiceCapture(button);
    showVoiceCaptureError(button, error);
  }
}

if (micBtn) {
  micBtn.title = "Record one voice instruction; Sia submits it when you pause. For continuous voice requests, start Sia Live and speak naturally.";
  micBtn.addEventListener("click", () => toggleVoiceCapture(micBtn, async (transcript) => {
    const spokenTask = SiaVoiceActivity.stripWakePrefix(transcript);
    if (!spokenTask) {
      input.placeholder = "I didn’t hear a task. Start Sia Live or record your request again.";
      window.setTimeout(() => {
        if (input && input.placeholder.startsWith("I didn’t hear a task")) input.placeholder = defaultMicPlaceholder;
      }, 7000);
      return;
    }
    const existing = input.value.trim();
    input.value = existing ? existing + " " + spokenTask : spokenTask;
    if (existing || pendingAttachedFiles.length || editingMessageId || sendBtn.disabled) {
      input.focus();
      return;
    }
    if (composer) composer.requestSubmit();
  }));
}

// Keep browser-native speech recognition for Live Voice where available.
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let isListening = false;
let shouldBeListening = false;
let accumulatedTranscript = "";
let silenceTimer = null;
let lastSpokenText = "";
let liveSpeechFallbackActive = !SpeechRecognition;
const LIVE_SPEECH_LANGUAGES = new Set(["en-IN", "en-US", "hi-IN"]);
const LIVE_SPEECH_LANGUAGE_KEY = "siaLiveSpeechLanguage";

if (liveRecognitionLanguageSelect) {
  try {
    const savedLanguage = readPreference(LIVE_SPEECH_LANGUAGE_KEY);
    if (LIVE_SPEECH_LANGUAGES.has(savedLanguage)) liveRecognitionLanguageSelect.value = savedLanguage;
  } catch (_) { }
}

if (SpeechRecognition) {
  recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 3;
  recognition.lang = liveRecognitionLanguageSelect?.value || "en-IN";
  recognition.onstart = () => {
    isListening = true;
    // Some browsers deliver `start` or `error` after stop() has already been
    // requested. Never let that stale event reopen capture while Sia thinks
    // or speaks.
    if (!SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState })) {
      shouldBeListening = false;
      try { recognition.stop(); } catch (_) { }
    }
  };
  recognition.onresult = (event) => {
    if (!SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState })) return;
    if (SiaVoiceActivity.usesPcDictation() || SiaVoiceActivity.selectedMicrophone()) return;
    let interim = "";
    let final = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const candidates = Array.from({ length: result.length }, (_, index) => result[index] || null);
      const transcript = SiaVoiceActivity.chooseSpeechAlternative(candidates);
      if (result.isFinal) final = [final, transcript].filter(Boolean).join(" ");
      else interim = [interim, transcript].filter(Boolean).join(" ");
    }
    const transcript = SiaVoiceActivity.combineTranscriptParts(accumulatedTranscript, final, interim);
    accumulatedTranscript = transcript.committed;
    const currentText = transcript.current;
    liveSegmentNativeFinal = Boolean(final && !interim);
    lastSpokenText = currentText;
    if (isLiveModeActive) handleLiveSpeechResult(currentText, liveSegmentNativeFinal);
    // Keep finalized chunks until the silence debounce dispatches the whole
    // request; some browsers finalize a long task in several separate chunks.
  };
  recognition.onerror = (event) => {
    if (SiaVoiceActivity.usesPcDictation()) return;
    if (event.error === "no-speech") return;
    isListening = false;
    if (!SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState })) {
      shouldBeListening = false;
      return;
    }
    console.warn("Live speech recognition error:", event.error);
    shouldBeListening = false;
    isListening = false;
    if (isLiveModeActive) {
      liveSpeechFallbackActive = true;
      if (liveAssistantCaption) liveAssistantCaption.textContent = "Switching to SIA audio transcription…";
      startLiveSpeechSegment();
    }
  };
  recognition.onend = () => {
    isListening = false;
    if (shouldBeListening && SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState })) {
      window.setTimeout(() => {
        if (shouldBeListening && !isListening && SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState })) {
          try { recognition.start(); } catch (_) { }
        }
      }, 150);
    }
  };
}

if (liveRecognitionLanguageSelect) {
  liveRecognitionLanguageSelect.addEventListener("change", () => {
    const language = liveRecognitionLanguageSelect.value;
    if (!LIVE_SPEECH_LANGUAGES.has(language)) return;
    try { savePreference(LIVE_SPEECH_LANGUAGE_KEY, language); } catch (_) { }
    if (!recognition) return;
    recognition.lang = language;
    if (shouldBeListening) {
      try { recognition.stop(); } catch (_) { }
    }
  });
}

function startListening() {
  if (liveListenResumeTimer) { window.clearTimeout(liveListenResumeTimer); liveListenResumeTimer = null; }
  if (!isLiveModeActive || isLiveMuted || liveState === "THINKING" || liveState === "SPEAKING") return;
  if (liveState !== "LISTENING") setLiveState("LISTENING");
  if (!liveMicStream && !liveMicPending) startMicVisualizer();
  if (liveState !== "LISTENING") return;
  // Native recognition uses its own default input. When the user chooses
  // another mic, transcribe the recording made by that exact device.
  if (SiaVoiceActivity.usesPcDictation() || SiaVoiceActivity.selectedMicrophone() || !recognition || liveSpeechFallbackActive) {
    if (isLiveModeActive && liveAssistantCaption) {
      if (typeof MediaRecorder !== "undefined" && navigator.mediaDevices?.getUserMedia) {
        liveAssistantCaption.textContent = SiaVoiceActivity.usesPcDictation()
          ? "Windows dictation is on. Speak your request in English, then pause."
          : "Speak your full request; SIA will act after you pause.";
      } else {
        loseLiveMicrophone("This browser cannot record audio for Live Voice. Try a browser with microphone recording support.");
        return;
      }
    }
    startLiveSpeechSegment();
    return;
  }
  startLiveSpeechSegment();
  shouldBeListening = true;
  accumulatedTranscript = "";
  lastSpokenText = "";
  if (isListening) return;
  try {
    recognition.start();
  } catch (error) {
    if (error?.name === "InvalidStateError") return;
    console.warn("Live speech recognition could not start; switching to audio transcription:", error?.message || error);
    liveSpeechFallbackActive = true;
    shouldBeListening = false;
    liveAssistantCaption.textContent = "Switching to SIA audio transcription…";
    startLiveSpeechSegment();
  }
}

function stopListening() {
  liveSegmentTranscribing?.abort();
  liveSegmentTranscribing = null;
  liveSegmentNativeFinal = false;
  accumulatedTranscript = "";
  lastSpokenText = "";
  if (liveListenResumeTimer) { window.clearTimeout(liveListenResumeTimer); liveListenResumeTimer = null; }
  shouldBeListening = false;
  isListening = false;
  if (silenceTimer) { window.clearTimeout(silenceTimer); silenceTimer = null; }
  if (recognition) { try { recognition.stop(); } catch (_) {} }
}
// -------------------------------------------------------------
// Live Voice listens while open, then pauses capture during processing and Sia playback.
// -------------------------------------------------------------
let isLiveModeActive = false;
let liveState = "IDLE"; // "IDLE" | "LISTENING" | "THINKING" | "SPEAKING" | "MUTED"
let isLiveMuted = false;
let liveAudioCtx = null;
let liveAnalyser = null;
let liveMicStream = null;
let liveMicPending = false;
let liveMeterTimer = null;
let liveSegmentRecorder = null;
let liveSegmentChunks = [];
let liveSegmentSilenceTimer = null;
let liveSegmentMaxTimer = null;
let liveSegmentTranscribing = null;
let liveSegmentDiscard = false;
let liveSegmentLastVoiceAt = 0;
let liveSegmentVoiceFrames = 0;
let liveSegmentHadError = false;
let liveSegmentHadVoice = false;
let liveSegmentNativeFinal = false;
let liveNoiseFloor = 0.003;
let liveNoiseCalibrationStartedAt = 0;
let liveMicReadyAt = 0;
let liveMicSignalSeen = false;
let liveMicNoVoiceNoticeShown = false;
let liveMicRequestId = 0;
let liveListenResumeTimer = null;
let lastSiaReplyForEcho = "";
let lastSiaReplyEchoUntil = 0;
// Submit shortly after a final speech result. Interim-only results wait longer
// because some browsers revise them as recognition catches up.
const LIVE_FINAL_PAUSE_MS = 1_200;
const LIVE_INTERIM_PAUSE_MS = 2_500;
const LIVE_POST_SPEECH_GUARD_MS = 900;
const LIVE_ECHO_FILTER_MS = 8_000;

function scheduleLiveListening(delayMs = LIVE_POST_SPEECH_GUARD_MS, readyText = "I’m here. Go ahead with your next request.") {
  if (liveListenResumeTimer) window.clearTimeout(liveListenResumeTimer);
  if (!isLiveModeActive || isLiveMuted) return;
  setLiveState("THINKING");
  liveStatusText.textContent = "Getting ready to listen…";
  setLiveMicStatus("Microphone paused until the next turn.");
  liveListenResumeTimer = window.setTimeout(() => {
    liveListenResumeTimer = null;
    if (!isLiveModeActive || isLiveMuted) return;
    if (isSiaSpeaking()) {
      scheduleLiveListening(250, readyText);
      return;
    }
    liveUserCaption.textContent = "";
    setLiveState("LISTENING");
    startListening();
    // Starting a recorder can set a generic hint. Keep the reason for the
    // last failed or uncertain turn visible until the next request.
    if (liveState === "LISTENING") liveAssistantCaption.textContent = readyText;
  }, Math.max(0, delayMs));
}

function stopLiveSpeechSegment(discard = false) {
  if (discard) liveSegmentDiscard = true;
  if (liveSegmentDiscard) liveSegmentRecorder?.transcription?.abort();
  if (liveSegmentSilenceTimer) { clearTimeout(liveSegmentSilenceTimer); liveSegmentSilenceTimer = null; }
  if (liveSegmentMaxTimer) { clearTimeout(liveSegmentMaxTimer); liveSegmentMaxTimer = null; }
  if (liveSegmentRecorder && liveSegmentRecorder.state !== "inactive") {
    try { liveSegmentRecorder.stop(); } catch (_) { }
  }
}

function startLiveSpeechSegment() {
  if (!SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState }) ||
      liveSegmentRecorder || liveSegmentTranscribing || !liveMicStream ||
      typeof MediaRecorder === "undefined") return;
  try {
    const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    const mimeType = preferredTypes.find((type) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(type));
    const recorder = mimeType ? new MediaRecorder(liveMicStream, { mimeType }) : new MediaRecorder(liveMicStream);
    const segmentTurn = liveTurn;
    const pc = SiaVoiceActivity.usesPcDictation();
    liveSegmentRecorder = recorder;
    recorder.pc = pc;
    recorder.speechStartedAt = Date.now();
    liveSegmentChunks = [];
    liveSegmentDiscard = false;
    liveSegmentHadVoice = false;
    liveSegmentLastVoiceAt = Date.now();
    recorder.addEventListener("dataavailable", (event) => {
      if (liveSegmentRecorder === recorder && event.data?.size) liveSegmentChunks.push(event.data);
    });
    recorder.addEventListener("error", (event) => {
      if (liveSegmentRecorder !== recorder) return;
      console.warn("[SIA Live Voice] Recording error:", event.error?.message || "unknown error");
      liveSegmentDiscard = true;
      stopLiveSpeechSegment();
    });
    recorder.addEventListener("stop", async () => {
      if (liveSegmentRecorder !== recorder) return;
      // Some browsers deliver recorder stop before the unplug event.
      if (liveMicStream?.getAudioTracks?.().some(track => track.readyState === "ended")) {
        loseLiveMicrophone();
        return;
      }
      const capturedAt = recorder.speechStartedAt;
      const chunks = liveSegmentChunks;
      const discard = liveSegmentDiscard;
      const hadVoice = liveSegmentHadVoice;
      const nativeFinal = !pc && !SiaVoiceActivity.selectedMicrophone() && liveSegmentNativeFinal;
      const nativeText = String(lastSpokenText || accumulatedTranscript || "").trim();
      liveSegmentChunks = [];
      liveSegmentRecorder = null;
      liveSegmentHadVoice = false;
      liveSegmentNativeFinal = false;
      if (liveSegmentSilenceTimer) { clearTimeout(liveSegmentSilenceTimer); liveSegmentSilenceTimer = null; }
      if (liveSegmentMaxTimer) { clearTimeout(liveSegmentMaxTimer); liveSegmentMaxTimer = null; }
      if (segmentTurn !== liveTurn || !isLiveModeActive || isLiveMuted || liveState !== "LISTENING") {
        recorder.transcription?.abort();
        return;
      }
      if (!hadVoice) {
        recorder.transcription?.abort();
        // Bound silent recordings locally. No audio is uploaded without speech.
        window.setTimeout(startLiveSpeechSegment, 0);
        return;
      }
      if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }

      // Keep browser speech recognition as the free path when it finalizes
      // the utterance. Transcribe the recorded audio only when it did not.
      if (!discard && nativeFinal && nativeText) {
        dispatchLiveConversation(nativeText, null, capturedAt);
        return;
      }

      let audio = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (discard || !audio.size) {
        recorder.transcription?.abort();
        const message = "Recording failed. Please repeat your full request.";
        liveAssistantCaption.textContent = message;
        addErrorMessage(message);
        scheduleLiveListening(1000, message);
        return;
      }
      const transcription = recorder.transcription ?? new AbortController();
      liveSegmentTranscribing = transcription;
      let deadline, connectionId;
      const recordingTurn = liveTurn;
      liveSegmentHadError = false;
      if (liveState === "LISTENING") {
        liveAssistantCaption.textContent = "Transcribing the complete request…";
        setLiveState("THINKING");
        setLiveMicStatus("Converting speech to text. No task has started yet.");
      }
      try {
        if (pc) {
          liveAssistantCaption.textContent = "Waiting for Windows speech. Your recording is still in this browser.";
          setLiveMicStatus("Preparing your PC. No task has started yet.");
          const prepared = await SiaVoiceActivity.preparePcRecording(audio, transcription, false, recorder.pcReady);
          if (recordingTurn !== liveTurn || liveSegmentTranscribing !== transcription ||
              !isLiveModeActive || isLiveMuted || liveState !== "THINKING" || transcription.signal.aborted) return;
          audio = prepared.pcm;
          connectionId = prepared.connectionId;
          liveAssistantCaption.textContent = "Transcribing on your PC…";
          setLiveMicStatus("Converting speech to text. No task has started yet.");
        }
        deadline = window.setTimeout(() => transcription.abort(new Error("Speech transcription timed out.")), 60_000);
        const response = await fetch(pc ? "/api/voice/transcribe/pc" : "/api/voice/transcribe", {
          method: "POST",
          signal: transcription.signal,
          credentials: "same-origin",
          headers: {
            ...(pc ? { "X-SIA-Dictation-Connection": connectionId } : {}),
            "Content-Type": audio.type || "audio/webm",
            "X-SIA-Transcription-Language": SiaVoiceActivity.getTranscriptionLanguageCode(
              liveRecognitionLanguageSelect?.value,
              recognition?.lang,
              navigator.language,
            ),
          },
          body: audio,
        });
        const result = await response.json().catch(() => ({}));
        if (recordingTurn !== liveTurn || liveSegmentTranscribing !== transcription) return;
        transcription.signal.throwIfAborted();
        if (response.status === 401) { showLogin(); throw new Error("Sign in to SIA before using Live Voice."); }
        if (!response.ok) throw new Error(result.error || "SIA could not transcribe that recording.");
        const transcript = String(result.text || "").trim();
        if (pc && result.needsReview !== false) {
          liveUserCaption.textContent = transcript;
          const warning = "Windows was unsure. Nothing ran. Please repeat your full request.";
          liveAssistantCaption.textContent = warning;
          scheduleLiveListening(1500, warning);
          return;
        }
        if (transcript && isLiveModeActive && !isLiveMuted && liveState === "THINKING") {
          accumulatedTranscript = transcript;
          lastSpokenText = transcript;
          // The recorder waits for a short finishing pause.
          // Dispatch its complete transcript directly instead of adding another
          // debounce that can make voice tasks feel unresponsive.
          dispatchLiveConversation(transcript, recordingTurn, capturedAt);
        } else if (isLiveModeActive && !isLiveMuted && liveState === "THINKING") {
          const message = nativeText
            ? "I caught only part of that request. Please repeat the full task."
            : "I didn’t catch that. Please try your request again.";
          liveUserCaption.textContent = nativeText ? `"${nativeText}"` : "";
          liveAssistantCaption.textContent = message;
          addErrorMessage(message);
          scheduleLiveListening(1200, message);
        }
      } catch (error) {
        if (recordingTurn !== liveTurn || liveSegmentTranscribing !== transcription) return;
        if (error?.authRequired) return showLogin();
        liveSegmentHadError = true;
        console.warn("[SIA Live Voice] Transcription failed:", error.message);
        if (isLiveModeActive && !isLiveMuted && liveState === "THINKING") {
          const message = nativeText
            ? `I caught only part of that request, and audio transcription failed: ${error.message || "unknown error"}`
            : error.message || "SIA could not transcribe that recording. Try again.";
          liveAssistantCaption.textContent = message;
          addErrorMessage(message);
          scheduleLiveListening(1200, message);
        }
      } finally {
        window.clearTimeout(deadline);
        if (liveSegmentTranscribing === transcription) {
          liveSegmentTranscribing = null;
          if (isLiveModeActive && !isLiveMuted && liveState === "LISTENING") startLiveSpeechSegment();
        }
      }
    }, { once: true });
    recorder.start();
    // Start before the user speaks so the first word is retained.
    // Silent segments are discarded every fifteen seconds.
    liveSegmentSilenceTimer = window.setTimeout(() => {
      if (liveSegmentRecorder === recorder && !liveSegmentHadVoice) stopLiveSpeechSegment();
    }, 15_000);
  } catch (error) {
    liveSegmentRecorder = null;
    console.warn("[SIA Live Voice] Could not start audio recording:", error.message);
    if (SiaVoiceActivity.usesPcDictation() || SiaVoiceActivity.selectedMicrophone() || !recognition || liveSpeechFallbackActive) {
      loseLiveMicrophone("Recording could not start. Check your microphone and choose Retry mic.");
    }
  }
}

function getAudioContext() {
  if (!liveAudioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) liveAudioCtx = new AudioCtx();
  }
  if (liveAudioCtx && liveAudioCtx.state === "suspended") {
    liveAudioCtx.resume().catch(() => { });
  }
  return liveAudioCtx;
}

function playChime(type) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (type === "start") {
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (type === "send") {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(1040, now + 0.18);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.2);
    } else if (type === "ready") {
      osc.frequency.setValueAtTime(659, now);
      osc.frequency.setValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now);
      osc.stop(now + 0.16);
    } else if (type === "interrupt") {
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(200, now + 0.1);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.1);
    }
  } catch (_) { }
}

function loseLiveMicrophone(message = "Microphone disconnected. Reconnect it, choose Retry mic and repeat the full request.") {
  stopMicVisualizer();
  // A finished request or an approval can still be in progress. Leave it
  // alone and request a new input only when listening resumes.
  if (!isLiveModeActive || isLiveMuted || liveState !== "LISTENING") return;
  liveTurn++;
  stopListening();
  setLiveState("ERROR", "Microphone unavailable");
  liveUserCaption.textContent = "";
  liveAssistantCaption.textContent = message;
  liveMuteLabel.textContent = "Retry mic";
  liveMuteBtn.title = "Retry microphone connection";
  setLiveMicStatus("Listening stopped. The unfinished recording was discarded.", "error");
}

function retryLiveMicrophone() {
  if (!isLiveModeActive || isLiveMuted || liveState !== "ERROR" || liveApproval) return;
  liveMuteLabel.textContent = "Mute";
  liveMuteBtn.title = "Mute/Unmute Mic";
  liveAssistantCaption.textContent = "Reconnecting the microphone…";
  setLiveState("LISTENING");
  startListening();
}

async function startMicVisualizer() {
  if (liveMicPending || liveMicStream) return;
  const requestId = ++liveMicRequestId;
  liveMicPending = true;
  try {
    setLiveMicStatus("Requesting microphone permission…");
    const ctx = getAudioContext();
    if (!ctx || !navigator.mediaDevices?.getUserMedia) {
      setLiveMicStatus("Microphone level monitoring is unavailable in this browser.", "warning");
      if (!recognition || liveSpeechFallbackActive || SiaVoiceActivity.usesPcDictation() || SiaVoiceActivity.selectedMicrophone()) {
        loseLiveMicrophone("Live Voice cannot access audio in this browser. Check microphone access or try a supported browser.");
      }
      return;
    }

    const requestedStream = await navigator.mediaDevices.getUserMedia({
      audio: SiaVoiceActivity.recordingConstraints(SiaVoiceActivity.usesPcDictation()),
    });
    if (!isLiveModeActive || requestId !== liveMicRequestId) {
      requestedStream.getTracks().forEach((track) => track.stop());
      return;
    }
    liveMicStream = requestedStream;
    const tracks = requestedStream.getAudioTracks();
    if (!tracks.length || tracks.some(track => track.readyState === "ended")) {
      loseLiveMicrophone();
      return;
    }
    for (const track of tracks) {
      track.enabled = !isLiveMuted && liveState === "LISTENING";
      track.addEventListener("ended", () => {
        if (requestId === liveMicRequestId && liveMicStream === requestedStream) loseLiveMicrophone();
      }, { once: true });
    }
    const source = ctx.createMediaStreamSource(liveMicStream);
    liveAnalyser = ctx.createAnalyser();
    liveAnalyser.fftSize = 1024;
    source.connect(liveAnalyser);

    const dataArray = new Float32Array(liveAnalyser.fftSize);
    const byteDataArray = new Uint8Array(liveAnalyser.fftSize);
    liveMicReadyAt = Date.now();
    liveNoiseCalibrationStartedAt = liveMicReadyAt;
    liveNoiseFloor = 0.003;
    liveMicSignalSeen = false;
    liveMicNoVoiceNoticeShown = false;
    startLiveSpeechSegment();
    if (requestId !== liveMicRequestId) return;
    if (!isLiveMuted && liveState === "LISTENING") setLiveMicStatus("Microphone active. Speak naturally; no wake phrase needed.");
    function checkEnergy() {
      if (!isLiveModeActive || requestId !== liveMicRequestId) return;
      let squareSum = 0;
      if (typeof liveAnalyser.getFloatTimeDomainData === "function") {
        liveAnalyser.getFloatTimeDomainData(dataArray);
        for (let i = 0; i < dataArray.length; i++) {
          squareSum += dataArray[i] * dataArray[i];
        }
      } else {
        liveAnalyser.getByteTimeDomainData(byteDataArray);
        for (let i = 0; i < byteDataArray.length; i++) {
          const sample = (byteDataArray[i] - 128) / 128;
          squareSum += sample * sample;
        }
      }
      const rms = Math.sqrt(squareSum / dataArray.length);
      const canCapture = SiaVoiceActivity.canCaptureLiveInput({ active: isLiveModeActive, muted: isLiveMuted, state: liveState });
      const liveVoiceThreshold = { minimum: 0.002, maximum: 0.012, multiplier: 1.5 };
      const activity = liveSegmentRecorder ? (liveSegmentRecorder.activity ||= {}) : {};
      const frame = canCapture && SiaVoiceActivity.measureVoice(activity, rms, Date.now(), liveNoiseFloor, liveVoiceThreshold);
      const speakingNow = Boolean(frame?.active);
      if (frame?.noiseOnly && liveSegmentHadVoice && !lastSpokenText) {
        liveSegmentHadVoice = false;
        liveMicSignalSeen = false;
        if (liveSegmentMaxTimer) { clearTimeout(liveSegmentMaxTimer); liveSegmentMaxTimer = null; }
        const recorder = liveSegmentRecorder;
        liveSegmentSilenceTimer = window.setTimeout(() => {
          if (liveSegmentRecorder === recorder && !liveSegmentHadVoice) stopLiveSpeechSegment();
        }, 15000);
        setLiveMicStatus("Steady background sound detected. Speak near the microphone.", "warning");
      }
      const calibrationElapsed = Date.now() - liveNoiseCalibrationStartedAt;
      if (canCapture && !speakingNow && calibrationElapsed < 600) {
        liveNoiseFloor = SiaVoiceActivity.updateNoiseFloor(liveNoiseFloor, rms, calibrationElapsed, {
          ...liveVoiceThreshold,
          maximumNoiseFloor: 0.006,
          adaptationRate: 0.1,
        });
      }

      const meterLevel = canCapture ? Math.min(1, rms * 20) : 0;
      liveAudioBars.forEach((bar, index) => {
        const shape = 0.35 + 0.65 * (1 - Math.abs(index - 3) / 4);
        bar.style.height = `${Math.round(3 + meterLevel * 18 * shape)}px`;
      });
      if (speakingNow) {
        liveMicSignalSeen = true;
        liveMicNoVoiceNoticeShown = false;
        if (liveMicStatus?.dataset.state !== "speech") {
          setLiveMicStatus("Voice detected — finish your request, then pause to send.", "speech");
        }
      } else if (canCapture && !liveMicSignalSeen && !liveMicNoVoiceNoticeShown && Date.now() - liveMicReadyAt >= 7_000) {
        setLiveMicStatus("Mic is connected, but no voice level is detected. Check your selected input and mic permission.", "warning");
        liveMicNoVoiceNoticeShown = true;
      }

      if (canCapture && typeof MediaRecorder !== "undefined") {
        if (speakingNow) {
          if (liveSegmentVoiceFrames === 0 && !liveSegmentRecorder && !liveSegmentTranscribing) {
            accumulatedTranscript = "";
            lastSpokenText = "";
            liveSegmentNativeFinal = false;
          }
          liveSegmentVoiceFrames += 1;
          if (liveSegmentVoiceFrames >= 2) {
            if (!liveSegmentRecorder && !liveSegmentTranscribing) {
              startLiveSpeechSegment();
            }
            // Speech resumed after a pause. The previous final result may
            // describe only the first half of this instruction.
            if (liveSegmentHadVoice && Date.now() - liveSegmentLastVoiceAt > 350) {
              liveSegmentNativeFinal = false;
              // A final result from the first phrase has its own timer. It
              // must not stop the recorder in the middle of the next phrase.
              if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
            }
            liveSegmentLastVoiceAt = Date.now();
            if (liveSegmentRecorder && !liveSegmentHadVoice) {
              liveSegmentHadVoice = true;
              if (liveSegmentRecorder.pc) SiaVoiceActivity.startPcPreparation(liveSegmentRecorder);
              liveSegmentRecorder.speechStartedAt = Date.now();
              if (liveSegmentSilenceTimer) { clearTimeout(liveSegmentSilenceTimer); liveSegmentSilenceTimer = null; }
              liveSegmentMaxTimer = window.setTimeout(() => {
                liveSegmentDiscard = true;
                stopLiveSpeechSegment();
              }, 180_000);
            }
          }
        } else {
          liveSegmentVoiceFrames = 0;
          const silenceEndMs = SiaVoiceActivity.getLiveSilenceEndMs({
            hasFinalTranscript: liveSegmentNativeFinal,
            finalPauseMs: LIVE_FINAL_PAUSE_MS,
          });
          if (liveSegmentRecorder && liveSegmentHadVoice && Date.now() - liveSegmentLastVoiceAt >= silenceEndMs) stopLiveSpeechSegment();
        }
      }

      // Silence detection must continue when SIA has focused another tab.
      liveMeterTimer = window.setTimeout(checkEnergy, 25);
    }
    checkEnergy();
  } catch (error) {
    if (!isLiveModeActive || requestId !== liveMicRequestId) return;
    console.warn("[SIA Live Voice] Microphone access failed:", error.message);
    loseLiveMicrophone(error.name === "OverconstrainedError" || SiaVoiceActivity.selectedMicrophone()
      ? voiceErrorMessage(error)
      : error.name === "NotAllowedError"
      ? "Allow microphone access for SIA in your browser settings, then choose Retry mic."
      : "Check that the microphone is connected and available, then choose Retry mic.");
  } finally {
    if (requestId === liveMicRequestId) liveMicPending = false;
  }
}

function stopMicVisualizer() {
  liveMicRequestId += 1;
  liveMicPending = false;
  stopLiveSpeechSegment(true);
  liveSegmentRecorder = null;
  liveSegmentChunks = [];
  liveSegmentHadVoice = false;
  liveAnalyser = null;
  liveSegmentVoiceFrames = 0;
  if (liveMeterTimer) {
    window.clearTimeout(liveMeterTimer);
    liveMeterTimer = null;
  }
  if (liveMicStream) {
    liveMicStream.getTracks().forEach((t) => t.stop());
    liveMicStream = null;
  }
}

function setLiveState(state, message = "") {
  liveState = state;
  // The audio-transcription fallback records directly from the shared mic
  // stream. Stop and discard any open segment while SIA thinks or speaks so
  // it cannot keep the recorder lock and prevent the next listening turn.
  if (state !== "LISTENING") {
    stopLiveSpeechSegment(true);
    liveSegmentVoiceFrames = 0;
  }
  for (const track of liveMicStream?.getAudioTracks() || []) {
    track.enabled = state === "LISTENING" && !isLiveMuted;
  }
  liveVoiceOverlay.classList.remove("state-listening", "state-thinking", "state-speaking");

  if (state === "LISTENING") {
    liveVoiceOverlay.classList.add("state-listening");
    liveStatusText.textContent = "Listening...";
    liveModelBadge.hidden = true;
    if (liveMicStream) {
      liveMicReadyAt = Date.now();
      liveMicSignalSeen = false;
      liveMicNoVoiceNoticeShown = false;
      setLiveMicStatus("Microphone ready. Speak your full request without a wake phrase.");
    }
  } else if (state === "THINKING") {
    liveVoiceOverlay.classList.add("state-thinking");
    liveStatusText.textContent = "Sia is thinking...";
    setLiveMicStatus("Waiting for a response…");
  } else if (state === "SPEAKING") {
    liveVoiceOverlay.classList.add("state-speaking");
    liveStatusText.textContent = message || "Sia is speaking...";
    setLiveMicStatus("Microphone paused while SIA replies.");
  } else if (state === "MUTED") {
    liveStatusText.textContent = "Mic Muted";
    setLiveMicStatus("Microphone muted.");
  } else if (state === "ERROR") {
    liveStatusText.textContent = message || "Microphone Error";
    setLiveMicStatus(message || "Microphone unavailable.", "error");
  }
}

function setLiveMicStatus(message, state = "") {
  if (!liveMicStatus) return;
  liveMicStatus.textContent = message;
  liveMicStatus.dataset.state = state;
}

// Device and browser actions must be executed by the server-side dispatcher
// and the paired companions. Opening a local page from this hosted UI created
// duplicate tabs on the wrong device before the real action was confirmed.
function detectAndLaunchImmediate() { return null; }

function handleLiveSpeechResult(text, isFinal = false) {
  if (!text || text.trim().length === 0) return;
  // A few browser engines can deliver buffered playback audio just after the
  // microphone is re-armed. Drop text that substantially repeats Sia's last
  // spoken answer instead of showing it as a new user command.
  if (Date.now() <= lastSiaReplyEchoUntil && SiaVoiceActivity.isLikelySpeechEcho(text, lastSiaReplyForEcho)) {
    if (silenceTimer) { window.clearTimeout(silenceTimer); silenceTimer = null; }
    return;
  }

  // Live Voice accepts direct speech. A Sia prefix is optional and removed
  // when present; saying only the name is not sent as an empty task.
  const command = SiaVoiceActivity.parseLiveCommand(text);
  if (command === null) return;
  text = command;
  if (!text) {
    liveAssistantCaption.textContent = "I heard you. Tell me what you need.";
    if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
    return;
  }
  liveUserCaption.textContent = `"${text}"`;

  // Natural voice interruption: if assistant is currently speaking when user starts talking, stop audio immediately
  if (liveState === "SPEAKING") {
    playChime("interrupt");
    stopSpeaking(false);
    setLiveState("LISTENING");
  }

  // Clear previous timer
  if (silenceTimer) {
    clearTimeout(silenceTimer);
    silenceTimer = null;
  }

  // Wait longer on interim speech so Sia is less likely to submit a partial
  // sentence while the user is pausing to think.
  const pauseDuration = isFinal ? LIVE_FINAL_PAUSE_MS : LIVE_INTERIM_PAUSE_MS;
  silenceTimer = setTimeout(() => {
    if (isLiveModeActive && !isLiveMuted && text.trim().length > 0 && liveState === "LISTENING") {
      // The browser's speech result is a stronger pause signal than the audio
      // meter. Stop the backup recording here so steady room noise cannot keep
      // the meter above threshold and leave Live Voice listening forever.
      if (liveSegmentRecorder && liveSegmentHadVoice) {
        stopLiveSpeechSegment();
        return;
      }
      dispatchLiveConversation(text.trim());
    }
  }, pauseDuration);
}

let liveTurn = 0;
let liveRequestGeneration = null;
// SIA returns these errors as JSON. An unrecognized gateway response can
// instead mean that a request ran and only the answer was lost.
const liveServiceErrors = new Set([
  "AI_PROVIDER_TIMEOUT",
  "AI_FREE_QUOTA_EXHAUSTED", "AI_PROVIDER_NOT_CONFIGURED", "AI_PROVIDER_RATE_LIMITED",
  "AI_PROVIDER_UNAVAILABLE", "AI_RESPONSE_TRUNCATED", "INCOMPLETE_STREAM", "CHAT_INDEX_UNAVAILABLE",
]);
function isMessagingRequest(text) {
  // Only a routing hint. The server authenticates and reparses the exact
  // instruction before deciding whether a message can be sent.
  return (/\bwhatsapp\b/i.test(text) && /\b(?:send|text|message|tell|dm)\b/i.test(text)) ||
    /^\s*(?:(?:hey\s+)?sia[\s,:-]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:send\s+(?:a\s+)?)?(?:message|text|msg|whatsapp)\s+/i.test(text);
}
function whatsAppSubmissionId(text) {
  return isMessagingRequest(text) ? globalThis.crypto?.randomUUID?.() : undefined;
}
async function dispatchLiveConversation(spokenText, recordingTurn = null, capturedAt = Date.now()) {
  if (!spokenText || spokenText.trim().length === 0) return;
  if (!isLiveModeActive || isLiveMuted || liveRequestGeneration === historyGeneration) return;
  // A server transcript finishes while the UI is thinking. Native speech
  // should only enter from listening, so late events cannot submit twice.
  if (recordingTurn === null ? liveState !== "LISTENING" : recordingTurn !== liveTurn || liveState !== "THINKING") return;
  const cleanedCommand = SiaVoiceActivity.parseLiveCommand(spokenText);
  const echo = capturedAt <= lastSiaReplyEchoUntil &&
    SiaVoiceActivity.isLikelySpeechEcho(spokenText, lastSiaReplyForEcho);
  if (!cleanedCommand || echo) {
    accumulatedTranscript = "";
    lastSpokenText = "";
    if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
    scheduleLiveListening(150, echo ? "Listening for your next request." : "I heard you. Tell me what you need.");
    return;
  }
  const turn = ++liveTurn;
  const generation = historyGeneration;
  const stillListening = () => isLiveModeActive && !isLiveMuted && turn === liveTurn;

  if (silenceTimer) {
    clearTimeout(silenceTimer);
    silenceTimer = null;
  }

  playChime("send");

  // Start local launch without waiting for unrelated UI work.
  detectAndLaunchImmediate(spokenText);

  // Pause speech recognition while Sia thinks and talks back
  shouldBeListening = false;
  accumulatedTranscript = "";
  lastSpokenText = "";
  if (recognition) {
    try { recognition.stop(); } catch (_) { }
  }

  setLiveState("THINKING");
  liveUserCaption.textContent = `"${spokenText}"`;
  liveAssistantCaption.textContent = "Sending your request…";

  // Add to background chat window history
  const clientTurnId = globalThis.crypto?.randomUUID?.();
  const liveUserElement = addUserMessage(spokenText);
  if (clientTurnId && liveUserElement?.dataset) liveUserElement.dataset.clientTurnId = clientTurnId;
  const conversationId = activeConversationId;
  let replyReceived = false;
  liveRequestGeneration = generation;
  const progress = setTimeout(() => {
    if (stillListening() && generation === historyGeneration && liveState === "THINKING") {
      liveAssistantCaption.textContent = "Still waiting for a reply. You don’t need to repeat the request.";
    }
  }, 6000);

  try {
    let forceCategory = null;
    let forceModel = null;
    const selectedVal = (liveAgentSelect && liveAgentSelect.value) || (overrideSelect && overrideSelect.value) || null;
    if (selectedVal) {
      if (selectedVal.startsWith("model:")) {
        forceModel = selectedVal.slice(6);
      } else {
        forceCategory = selectedVal;
      }
    }

    const res = await postInConversation(conversationId, "/api/chat", {
      method: "POST",
      credentials: "same-origin",
      signal: AbortSignal.timeout(90_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: cleanedCommand, forceCategory, forceModel, conversationId, clientTurnId,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        whatsAppSendId: whatsAppSubmissionId(cleanedCommand) }),
    });
    if (generation !== historyGeneration && res.status !== 409) return;
    if (res.status === 401) { showLogin(); return; }
    if (res.headers?.get?.("X-SIA-Memory") === "pending") showMemorySyncStatus("degraded");
    const data = await res.json().catch(error => {
      if (res.status >= 400 && res.status < 500) return null;
      throw error;
    });

    if (generation !== historyGeneration) {
      if (res.status === 409 && data?.code === "CHAT_BUSY") {
        keepUnsentDraft(cleanedCommand, [], null, conversationId);
      }
      return;
    }
    const detail = typeof data?.error === "string" ? data.error.trim() : "";
    const gatewayFailure = [502, 503, 504].includes(res.status) && !(detail && liveServiceErrors.has(data?.code));
    if (gatewayFailure || (res.ok && (typeof data?.answer !== "string" || !data.answer.trim()))) {
      throw new Error("Reply unavailable");
    }
    replyReceived = true;
    if (!res.ok) {
      if (res.status === 409 && data?.code === "CHAT_BUSY") {
        if (isLiveModeActive && turn === liveTurn) closeLiveMode();
        liveUserElement?.remove();
        keepUnsentDraft(cleanedCommand);
        watchChatWork(conversationId, generation, false, null, busyDraftNotice);
        return;
      }
      const err = detail || "Voice request failed (HTTP " + res.status + ").";
      addErrorMessage(err);
      if (stillListening()) {
        liveAssistantCaption.textContent = err;
        scheduleLiveListening(1200, err);
      }
      return;
    }

    if (data.userMessageAt) setMessageTime(liveUserElement, data.userMessageAt);
    if (data.userMessageId) {
      enableMessageEdit(liveUserElement, data.userMessageId);
      delete liveUserElement.dataset.clientTurnId;
    }
    addAssistantMessage(data.answer, data.routing, false, data.steps, false, data.dag, { id: data.assistantMessageId, at: data.assistantMessageAt, mediaIntent: data.mediaIntent });
    if (data.mediaIntent) openMediaStudioFromIntent(data.mediaIntent).catch(() => {});
    if (data.pendingConfirmation?.confirmationId && data.taskId) {
      const assistantBubble = chatWindow.lastElementChild?.querySelector(".bubble");
      const review = stillListening() && assistantBubble
        ? showLiveApproval(assistantBubble, answer => {
            if (stillListening()) speakLiveReply(answer, "Device Control", stillListening);
          })
        : null;
      renderChatApprovalCard(assistantBubble, data.taskId, data.pendingConfirmation, review);
      refreshConversationList().catch(() => {});
      if (review) liveAssistantCaption.textContent = "Review the action before SIA continues.";
      return;
    }
    refreshConversationList().catch(() => {});
    if (!stillListening()) return;

    // Update model badge with routed agent info
    if (data.routing) {
      liveModelName.textContent = `${data.routing.modelLabel} · ${data.routing.category}`;
      liveModelBadge.title = `${data.routing.why} (Classified via ${data.routing.classifiedBy})`;
      liveModelBadge.hidden = false;
    }

    speakLiveReply(data.answer, data.routing?.modelLabel || "AI", stillListening);
  } catch (err) {
    if (generation !== historyGeneration || conversationId !== activeConversationId) return;
    if (!replyReceived) {
      // A task may have run even if the response was lost. Only read history.
      // Replace the temporary bubble so the saved request appears just once.
      if (isLiveModeActive && turn === liveTurn) closeLiveMode();
      if (!clientTurnId) liveUserElement?.remove();
      addErrorMessage("SIA lost the reply to “" + spokenText + "”. Check this chat before retrying. SIA won’t repeat the task.", clientTurnId);
      watchChatWork(conversationId, generation, true);
      return;
    }
    if (!stillListening()) return;
    const message = "SIA could not display the reply. Check this chat before retrying.";
    liveAssistantCaption.textContent = message;
    addErrorMessage(message);
    if (isLiveModeActive && !isLiveMuted) scheduleLiveListening(1500, message);
  } finally {
    if (liveRequestGeneration === generation) liveRequestGeneration = null;
    clearTimeout(progress);
  }
}

function speakLiveReply(answer, label, stillListening) {
  liveAssistantCaption.textContent = answer;
  lastSiaReplyForEcho = String(answer || "");
  lastSiaReplyEchoUntil = Date.now() + LIVE_ECHO_FILTER_MS;
  setLiveState("SPEAKING", `Sia Speaking (${label})`);
  speakText(answer, null, () => {
    if (stillListening()) {
      playChime("ready");
      lastSiaReplyEchoUntil = Date.now() + LIVE_ECHO_FILTER_MS;
      scheduleLiveListening(LIVE_POST_SPEECH_GUARD_MS);
    }
  });
}

function openLiveMode() {
  if (chatWorkWatch) { scrollToBottom(); return; }
  if (liveRequestGeneration === historyGeneration) {
    addErrorMessage("SIA is still checking your last voice request. Its result will appear in this chat.");
    return;
  }
  cancelVoiceCapture();
  getAudioContext();
  playChime("start");
  isLiveModeActive = true;
  isLiveMuted = false;
  liveMuteBtn.classList.remove("muted");
  liveMuteLabel.textContent = "Mute";
  liveMuteBtn.title = "Mute/Unmute Mic";
  liveVoiceOverlay.hidden = false;
  liveUserCaption.textContent = "";
  liveAssistantCaption.textContent = "Speak your full request; SIA will act after you pause.";
  setLiveMicStatus("Requesting microphone permission…");
  stopSpeaking(false);
  setLiveState("LISTENING");
  startListening();
}

function closeLiveMode() {
  if (liveApproval) {
    dismissLiveApproval();
    scrollToBottom();
  }
  liveTurn++;
  playChime("interrupt");
  isLiveModeActive = false;
  liveVoiceOverlay.hidden = true;
  stopSpeaking(false);
  stopListening();
  stopMicVisualizer();
}

if (liveVoiceBtn) {
  liveVoiceBtn.addEventListener("click", openLiveMode);
  document.getElementById("voice-launch")?.addEventListener("click", openLiveMode);
}
if (liveCloseBtn) {
  liveCloseBtn.addEventListener("click", closeLiveMode);
}
if (liveEndBtn) {
  liveEndBtn.addEventListener("click", closeLiveMode);
}

// Live Orb Touch / Interruption
if (liveOrb) {
  liveOrb.addEventListener("click", () => {
    if (liveState === "ERROR") return retryLiveMicrophone();
    if (liveApproval || liveSegmentTranscribing || liveState === "THINKING") return;
    if (liveState === "SPEAKING") {
      playChime("interrupt");
      stopSpeaking(false);
      liveAssistantCaption.textContent = "Listening to you...";
      setLiveState("LISTENING");
      startListening();
    } else if (liveState !== "LISTENING" && !isLiveMuted) {
      playChime("start");
      setLiveState("LISTENING");
      startListening();
    }
  });
}

if (liveInterruptBtn) {
  liveInterruptBtn.addEventListener("click", () => {
    if (liveState !== "SPEAKING" || isLiveMuted || liveApproval) return;
    playChime("interrupt");
    stopSpeaking(false);
    liveAssistantCaption.textContent = "Interrupted. Listening...";
    setLiveState("LISTENING");
    startListening();
  });
}

if (liveMuteBtn) {
  liveMuteBtn.addEventListener("click", () => {
    if (liveState === "ERROR") return retryLiveMicrophone();
    isLiveMuted = !isLiveMuted;
    if (isLiveMuted) {
      // Discard unfinished speech, but keep a submitted request associated
      // with this session. If still muted when it returns, only chat updates.
      if (liveRequestGeneration !== historyGeneration) liveTurn++;
      playChime("interrupt");
      stopListening();
      stopSpeaking(false);
      liveMicStream?.getAudioTracks().forEach((track) => { track.enabled = false; });
      liveMuteBtn.classList.add("muted");
      liveMuteLabel.textContent = "Unmute";
      setLiveState("MUTED");
    } else {
      playChime("start");
      liveMuteBtn.classList.remove("muted");
      liveMuteLabel.textContent = "Mute";
      if (liveRequestGeneration === historyGeneration) {
        setLiveState("THINKING");
        return;
      }
      setLiveState("LISTENING");
      startListening();
    }
  });
}

// Keyboard shortcut: Spacebar in Live Mode
window.addEventListener("keydown", (e) => {
  if (!isLiveModeActive || liveApproval) return;
  if (e.code === "Space" && e.target.tagName !== "INPUT" && e.target.tagName !== "TEXTAREA" && e.target.tagName !== "SELECT") {
    e.preventDefault();
    if (liveState === "SPEAKING") {
      playChime("interrupt");
      stopSpeaking(false);
      liveAssistantCaption.textContent = "Interrupted. Listening...";
      setLiveState("LISTENING");
      startListening();
    } else if (lastSpokenText && lastSpokenText.trim().length > 0) {
      dispatchLiveConversation(lastSpokenText.trim());
    } else {
      liveMuteBtn.click();
    }
  } else if (e.code === "Escape") {
    closeLiveMode();
  }
});

// ============================================================
// Multimodal File Studio & Drag-and-Drop
// ============================================================
function renderFileChips() {
  if (!filePreviewBar) return;
  if (pendingAttachedFiles.length === 0) {
    filePreviewBar.hidden = true;
    filePreviewBar.innerHTML = "";
    return;
  }

  filePreviewBar.hidden = false;
  filePreviewBar.innerHTML = "";

  pendingAttachedFiles.forEach((file, index) => {
    const chip = document.createElement("div");
    chip.className = "file-chip";

    if (file.kind === "image" && file.dataUrl) {
      chip.innerHTML = `
        <img class="file-chip-thumb" src="${file.dataUrl}" alt="${escapeHtml(file.name)}" />
        <span class="file-chip-name">${escapeHtml(file.name)}</span>
        <button type="button" class="file-chip-remove" title="Remove">&times;</button>
      `;
    } else {
      const icon = file.kind === "tabular" ? "📊" : "📄";
      chip.innerHTML = `
        <span>${icon}</span>
        <span class="file-chip-name">${escapeHtml(file.name)}</span>
        <button type="button" class="file-chip-remove" title="Remove">&times;</button>
      `;
    }

    chip.querySelector(".file-chip-remove").addEventListener("click", () => {
      pendingAttachedFiles.splice(index, 1);
      renderFileChips();
    });

    filePreviewBar.appendChild(chip);
  });
}

async function handleFiles(fileList) {
  const scope = inputScope;
  if (!fileList || fileList.length === 0) return;

  for (const f of Array.from(fileList)) {
    const reader = new FileReader();
    reader.onerror = () => scope === inputScope && addErrorMessage(`Could not read ${f.name}: the browser could not open this file.`);
    const isPdf = f.type.toLowerCase() === "application/pdf" || /\.pdf$/i.test(f.name);
    const isXlsx = /\.xlsx$/i.test(f.name);

    if (f.type.startsWith("image/") || isPdf || isXlsx) {
      if (f.size > 10 * 1024 * 1024) {
        addErrorMessage(`Could not attach ${f.name}: images, PDFs, and Excel workbooks must be 10 MB or smaller.`);
        continue;
      }
      reader.onload = async (e) => {
        if (scope !== inputScope) return;
        try {
          const res = await fetch("/api/files/process", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: f.name,
              type: isPdf ? "application/pdf" : isXlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : f.type,
              dataUrl: e.target.result,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) throw new Error(data.error || "SIA could not process this image.");
          if (data.ok && data.file) {
            if (scope !== inputScope) return;
            pendingAttachedFiles.push(data.file);
            renderFileChips();
          } else throw new Error("SIA did not return a processed image.");
        } catch (err) {
          if (scope !== inputScope) return;
          console.error("File upload error:", err);
          addErrorMessage(`Could not attach ${f.name}: ${err.message}`);
        }
      };
      reader.readAsDataURL(f);
    } else {
      reader.onload = async (e) => {
        if (scope !== inputScope) return;
        try {
          const res = await fetch("/api/files/process", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: f.name,
              type: f.type,
              textContent: e.target.result,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) throw new Error(data.error || "SIA could not process this file.");
          if (data.ok && data.file) {
            if (scope !== inputScope) return;
            pendingAttachedFiles.push(data.file);
            renderFileChips();
          } else throw new Error("SIA did not return a processed file.");
        } catch (err) {
          if (scope !== inputScope) return;
          console.error("File processing error:", err);
          addErrorMessage(`Could not attach ${f.name}: ${err.message}`);
        }
      };
      reader.readAsText(f);
    }
  }
}

if (attachBtn && fileInput) {
  attachBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    handleFiles(e.target.files);
    fileInput.value = "";
  });
}

// Window Drag & Drop Overlay
let dragCounter = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragCounter++;
  if (dropZoneOverlay) dropZoneOverlay.hidden = false;
});
window.addEventListener("dragleave", (e) => {
  e.preventDefault();
  dragCounter--;
  if (dragCounter <= 0 && dropZoneOverlay) {
    dropZoneOverlay.hidden = true;
    dragCounter = 0;
  }
});
window.addEventListener("dragover", (e) => {
  e.preventDefault();
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragCounter = 0;
  if (dropZoneOverlay) dropZoneOverlay.hidden = true;
  if (e.dataTransfer && e.dataTransfer.files) {
    handleFiles(e.dataTransfer.files);
  }
});

// ============================================================
// Council of AI & Consensus Mode
// ============================================================
function updateConsensusUI() {
  if (!consensusToggleBtn) return;
  if (isConsensusModeActive) {
    consensusToggleBtn.classList.add("active");
    consensusToggleBtn.style.borderColor = "#a78bfa";
    consensusToggleBtn.style.background = "rgba(167, 139, 250, 0.15)";
    input.placeholder = "🏛️ Ask the Council of Multi-Model AI Specialists (parallel deliberation & fusion)...";
  } else {
    consensusToggleBtn.classList.remove("active");
    consensusToggleBtn.style.borderColor = "";
    consensusToggleBtn.style.background = "";
    input.placeholder = "Type or speak your task... (or drag & drop files)";
  }
}

if (consensusToggleBtn) {
  consensusToggleBtn.addEventListener("click", () => {
    isConsensusModeActive = !isConsensusModeActive;
    updateConsensusUI();
  });
}

function renderConsensusPerspectives(perspectives) {
  if (!Array.isArray(perspectives) || perspectives.length === 0) return "";

  const replies = perspectives.filter(p => p?.success && typeof p.response === "string" && p.response.trim());
  if (!replies.length) return "";
  const cardsHtml = replies
    .map((p) => `
      <div class="consensus-card">
        <div class="consensus-card-header">
          <span>${escapeHtml(p.label)}</span>
        </div>
        <div class="consensus-card-specialty">${escapeHtml(p.specialty)}</div>
        <div style="margin-top:8px; line-height:1.45; font-size:12.5px; opacity:0.9;">
          ${formatMarkdown(p.response.slice(0, 450))}${p.response.length > 450 ? "…" : ""}
        </div>
      </div>
    `)
    .join("");

  return `
    <div class="consensus-container">
      <div style="font-size:12px; font-family:var(--mono); color:#a78bfa; font-weight:700;">
        🏛️ Council · ${perspectives.length === 1 ? "1 reply received" : replies.length + " of " + perspectives.length + " replies received"}
      </div>
      <div class="consensus-perspectives-grid">
        ${cardsHtml}
      </div>
    </div>
  `;
}

// ============================================================
// Knowledge Graph Memory Modal Handlers
// ============================================================
function renderKnowledgeData(k) {
  if (!k) return;

  // User Profile
  if (knowledgeUserCard) {
    const prefs = Object.entries(k.user.preferences || {});
    knowledgeUserCard.innerHTML = `
      <div><strong>Name:</strong> ${escapeHtml(k.user.name || "Sir")}</div>
      <div style="margin-top:6px;"><strong>Preferences:</strong></div>
      <div style="font-size:12px; color:var(--text-dim); margin-top:2px;">
        ${prefs.length > 0 ? prefs.map(([key, val]) => `• ${escapeHtml(key)}: ${escapeHtml(val)}`).join("<br/>") : "<em>(learning as you chat)</em>"}
      </div>
    `;
  }

  // Active Projects
  if (knowledgeProjectsCard) {
    const projs = Object.entries(k.projects || {});
    knowledgeProjectsCard.innerHTML = projs.length > 0
      ? projs.map(([pName, pDesc]) => `<div><strong>${escapeHtml(pName)}:</strong> ${escapeHtml(pDesc)}</div>`).join("<div style='margin:4px 0;'></div>")
      : "<em style='color:var(--text-dim);'>No projects indexed yet.</em>";
  }

  // Contacts
  if (knowledgeContactsCard) {
    const conts = Object.entries(k.contacts || {});
    knowledgeContactsCard.innerHTML = conts.length > 0
      ? conts.map(([cName, cInfo]) => `<div><strong>${escapeHtml(cName)}:</strong> ${escapeHtml(cInfo)}</div>`).join("<div style='margin:4px 0;'></div>")
      : "<em style='color:var(--text-dim);'>No contacts indexed yet.</em>";
  }

  // Facts List
  if (knowledgeFactsList) {
    knowledgeFactsList.innerHTML = "";
    if (!k.facts || k.facts.length === 0) {
      knowledgeFactsList.innerHTML = "<div style='color:var(--text-dim); font-size:13px;'>No custom facts saved yet. Sia automatically extracts personal facts during conversation.</div>";
    } else {
      k.facts.slice().reverse().forEach((fact) => {
        const item = document.createElement("div");
        item.className = "knowledge-fact-item";
        item.innerHTML = `
          <span>${escapeHtml(fact.text)}</span>
          <button type="button" class="delete-fact-btn" title="Delete Fact">&times;</button>
        `;
        item.querySelector(".delete-fact-btn").addEventListener("click", async () => {
          try {
            const res = await fetch(`/api/memory/knowledge/${encodeURIComponent(fact.id)}`, { method: "DELETE" });
            const data = await res.json();
            if (data.ok) renderKnowledgeData(data.knowledge);
          } catch (e) {
            console.error("Delete fact error:", e);
          }
        });
        knowledgeFactsList.appendChild(item);
      });
    }
  }
}

function renderTaskPlaybook(container, playbook) {
  const sections = [["to_do", "To do"], ["to_ask", "To ask"], ["never_do", "Never do"]];
  if (!sections.every(([key]) => Array.isArray(playbook?.[key]))) {
    container.textContent = "Task preferences are unavailable. Reopen Memory Graph to retry.";
    return;
  }
  container.replaceChildren();
  for (const [key, title] of sections) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = title;
    const count = document.createElement("span");
    count.textContent = playbook[key].length;
    summary.append(count);
    const list = document.createElement("ul");
    for (const line of playbook[key]) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    details.append(summary, list);
    container.append(details);
  }
}

let knowledgeLoadId = 0;
async function loadKnowledgeGraph() {
  const loadId = ++knowledgeLoadId;
  const conversationId = activeConversationId;
  const container = document.getElementById("task-playbook");
  if (container) container.textContent = "Loading task preferences…";
  for (const panel of [knowledgeUserCard, knowledgeProjectsCard, knowledgeContactsCard, knowledgeFactsList]) {
    panel?.replaceChildren();
  }
  try {
    const res = await fetch("/api/memory/knowledge?" + new URLSearchParams({ conversationId }));
    const data = await res.json();
    if (loadId !== knowledgeLoadId || conversationId !== activeConversationId) return;
    if (!res.ok || !data.ok || !data.knowledge) throw new Error("Memory unavailable");
    if (container) renderTaskPlaybook(container, data.taskPlaybook);
    renderKnowledgeData(data.knowledge);
  } catch {
    if (container && loadId === knowledgeLoadId && conversationId === activeConversationId) {
      container.textContent = "SIA couldn't load this chat’s memory. Reopen Memory Graph to retry.";
    }
  }
}

if (knowledgeBtn && knowledgeOverlay) {
  knowledgeBtn.addEventListener("click", () => {
    knowledgeOverlay.hidden = false;
    loadKnowledgeGraph();
  });
}
if (knowledgeCloseBtn && knowledgeOverlay) {
  knowledgeCloseBtn.addEventListener("click", () => {
    knowledgeOverlay.hidden = true;
  });
}

if (knowledgeExportBtn) {
  knowledgeExportBtn.addEventListener("click", async () => {
    const originalText = knowledgeExportBtn.textContent;
    knowledgeExportBtn.disabled = true;
    knowledgeExportBtn.textContent = "Preparing…";
    try {
      const response = await fetch("/api/memory/export", { credentials: "same-origin", cache: "no-store" });
      if (response.status === 401) {
        showLogin();
        throw new Error("Sign in to download your SIA backup.");
      }
      if (!response.ok) throw new Error("SIA could not create the memory backup. Try again.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `sia-memory-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      knowledgeExportBtn.textContent = "Backup downloaded";
    } catch (error) {
      knowledgeExportBtn.title = error.message;
      knowledgeExportBtn.textContent = "Retry backup";
    } finally {
      knowledgeExportBtn.disabled = false;
      window.setTimeout(() => {
        knowledgeExportBtn.textContent = originalText;
      }, 2500);
    }
  });
}

if (forgetContextBtn) {
  forgetContextBtn.addEventListener("click", async () => {
    if (!activeConversationId) return;
    const confirmed = window.confirm("Forget recalled context for this chat? Its transcript, saved long-term facts, and active task will remain.");
    if (!confirmed) return;
    const originalText = forgetContextBtn.textContent;
    forgetContextBtn.disabled = true;
    forgetContextBtn.textContent = "Forgetting…";
    try {
      const query = new URLSearchParams({ conversationId: activeConversationId });
      const response = await fetch(`/api/memory/context?${query}`, { method: "DELETE", credentials: "same-origin", cache: "no-store" });
      if (response.status === 401) {
        showLogin();
        throw new Error("Sign in to manage SIA memory.");
      }
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not forget chat context.");
      forgetContextBtn.textContent = "Context forgotten";
      const badge = document.getElementById("knowledge-count-badge");
      if (badge) badge.textContent = "Earlier chat context cleared";
      setTimeout(() => { forgetContextBtn.textContent = originalText; }, 2000);
    } catch (error) {
      forgetContextBtn.textContent = error.message || "Could not forget context";
      setTimeout(() => { forgetContextBtn.textContent = originalText; }, 3000);
    } finally {
      forgetContextBtn.disabled = false;
    }
  });
}

if (addFactBtn) {
  addFactBtn.addEventListener("click", async () => {
    const factText = prompt("Enter a persistent fact or preference for Sia to remember:");
    if (!factText || !factText.trim()) return;

    try {
      const res = await fetch("/api/memory/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: factText.trim() }),
      });
      const data = await res.json();
      if (data.ok && data.knowledge) {
        renderKnowledgeData(data.knowledge);
      }
    } catch (err) {
      alert("Failed to save fact: " + err.message);
    }
  });
}

function generatedImageId(intent) {
  return intent?.kind === "image" && intent.generated === true && intent.ready === true ? intent.taskId : undefined;
}

function addGeneratedImageLink(bubble, taskId) {
  if (!bubble || typeof taskId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) return;
  const details = document.createElement("details");
  details.className = "generated-image";
  const summary = document.createElement("summary");
  summary.textContent = "View generated image";
  summary.style.cursor = "pointer";
  details.append(summary);
  // Restoring history must never submit another job or fetch every image.
  details.addEventListener("toggle", () => {
    if (!details.open || details.querySelector("img")) return;
    details.replaceChildren(summary);
    const image = document.createElement("img");
    image.alt = "SIA generated image";
    image.style.maxWidth = "100%";
    image.style.display = "block";
    const download = document.createElement("a");
    download.textContent = "Download image";
    download.download = "";
    download.href = "/api/media/tasks/" + encodeURIComponent(taskId) + "/download";
    image.addEventListener("error", () => {
      const notice = document.createElement("p");
      notice.textContent = "This temporary image could not be loaded. Check your connection or try again. It may have expired.";
      details.replaceChildren(summary, notice);
    }, { once: true });
    image.src = download.href;
    details.append(image, download);
  });
  bubble.append(details);
}

function actionLinkLabel(result, safeUrl) {
  // Companion receipts use opened: true. Only display actual names.
  for (const name of [result?.opened, result?.to]) {
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return new URL(safeUrl).hostname.replace(/^www\./i, "");
}

function addAssistantMessage(answer, routing, shouldSpeak = true, steps = [], fromCache = false, dag = null, { id, at, mediaTaskId, mediaIntent, target = chatWindow } = {}) {
  const el = document.createElement("div");
  el.className = "msg assistant";
  if (id) el.dataset.messageId = id;
  const requestedCategory = String((routing && routing.category) || "general");
  const category = /^[a-z0-9_-]{1,64}$/i.test(requestedCategory) ? requestedCategory : "general";
  const color = `var(--route-${category}, var(--accent))`;
  const isAutoRouted = routing && /model_matcher|model_catalog/.test(String(routing.classifiedBy || ""));
  const isCacheHit = fromCache || routing?.category === "cached";
  const modelLabel = String((routing && routing.modelLabel) || "Sia Assistant");
  const titleText = routing && routing.why ? routing.why : `Model: ${modelLabel}`;

  // Extract action URLs for client launching and interactive preview cards
  let actionUrls = [];
  if (Array.isArray(steps)) {
    for (const step of steps) {
      const res = step.result?.result || step.result;
      const url = res?.url || res?.openedUrl || (typeof res === "string" && res.startsWith("http") ? res : null);
      let safeUrl = null;
      try {
        if (typeof url === "string" && url.trim()) {
          const parsedUrl = new URL(url, window.location.href);
          if (parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:") safeUrl = parsedUrl.href;
        }
      } catch (_) { /* Ignore malformed or unsafe action URLs. */ }
      if (safeUrl) {
        actionUrls.push({
          action: step.action || "open_url",
          name: actionLinkLabel(res, safeUrl),
          url: safeUrl,
        });
      }
    }
  }

  el.innerHTML = `
    <div class="msg-meta">
      <div class="route-chip" style="--route-color:${escapeHtml(color)}" title="${escapeHtml(titleText)}">
        <span class="dot"></span>
        ${isCacheHit ? `<span class="cache-hit-badge" style="font-size:10px; font-weight:700; color:#5ee0c8; margin-right:4px; letter-spacing:0.4px; background:rgba(94,224,200,0.15); border:1px solid rgba(94,224,200,0.4); padding:2px 6px; border-radius:4px;">⚡ CACHE</span>` : ""}
        ${isAutoRouted ? `<span class="auto-route-badge" style="font-size:10px; font-weight:700; color:#38bdf8; margin-right:4px; letter-spacing:0.4px;">✨ AUTO</span>` : ""}
        <span class="model-name">${escapeHtml(modelLabel)}</span>
        <span>· ${escapeHtml(category.replace(/_/g, " "))}</span>
      </div>
      <button class="speak-btn" type="button" title="Read aloud">
        ${getSpeakerIcon(false)}
      </button>
      <button class="copy-response-btn" type="button" title="Copy response" aria-label="Copy response">⧉ Copy</button>
      <button class="download-response-btn" type="button" title="Download response as Markdown" aria-label="Download response as a Markdown file">⇩ .md</button>
    </div>
    <div class="bubble" style="--route-color:${escapeHtml(color)}">
      <div class="bubble-text">${formatMarkdown(answer)}</div>
    </div>
  `;

  const bubble = el.querySelector(".bubble");
  setMessageTime(el, at);
  el.dataset.downloadText = String(answer || "");
  addGeneratedImageLink(bubble, mediaTaskId ?? generatedImageId(mediaIntent));

  // Render Auto-DAG Checklist in REST mode if present
  if (dag && Array.isArray(dag.steps)) {
    const dagContainer = document.createElement("div");
    dagContainer.className = "dag-container";
    const totalSteps = Number.isSafeInteger(dag.totalSteps) && dag.totalSteps >= 0 ? dag.totalSteps : dag.steps.length;
    dagContainer.innerHTML = `
      <div class="dag-header">
        <span class="dag-badge">🌐 AUTONOMOUS GOAL PLANNER</span>
        <span class="dag-step-count">${totalSteps} SUB-TASKS</span>
      </div>
      <div class="dag-steps-list">
        ${dag.steps.map(s => `
          <div data-step-id="${escapeHtml(String(s.id))}" class="dag-step-item dag-step-${["running", "awaiting_confirmation", "completed", "failed", "pending"].includes(s.status) ? s.status : "completed"}">
            <span class="dag-step-icon">${s.status === 'failed' ? '❌' : s.status === 'awaiting_confirmation' ? '⏸' : s.status === 'pending' ? '⏳' : '✅'}</span>
            <span class="dag-step-title">${escapeHtml(s.title || s.task || "Task")}</span>
          </div>
        `).join("")}
      </div>
    `;
    bubble.prepend(dagContainer);
  }

  if (actionUrls.length > 0) {
    const actionContainer = document.createElement("div");
    actionContainer.style.cssText = "margin-top: 10px; display: flex; flex-wrap: wrap; gap: 8px;";
    for (const item of actionUrls) {
      const link = document.createElement("a");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "action-chip-link";
      link.style.cssText = "display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 8px; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; font-size: 12px; font-weight: 600; text-decoration: none; transition: all 0.2s ease;";
      link.innerHTML = `<span>🚀</span><span>Open ${escapeHtml(item.name)}</span><span style="opacity:0.75;">↗</span>`;
      actionContainer.appendChild(link);
    }
    bubble.appendChild(actionContainer);
  }

  const speakBtn = el.querySelector(".speak-btn");
  attachResponseCopyButton(el.querySelector(".copy-response-btn"), () => answer);
  speakBtn.addEventListener("click", () => {
    if (speakBtn.classList.contains("speaking")) {
      stopSpeaking(false);
    } else {
      speakText(answer, speakBtn);
    }
  });

  target.appendChild(el);
  if (target === chatWindow) scrollToBottom();

  if (shouldSpeak && autoVoiceEnabled && !isLiveModeActive) {
    speakText(answer, speakBtn);
  }
}

function addErrorMessage(text, lostTurnId) {
  const el = document.createElement("div");
  el.className = "msg assistant error";
  if (lostTurnId) {
    el.dataset.clientTurnId = lostTurnId;
    el.dataset.lostReply = "true";
  }
  el.innerHTML = `<div class="bubble">${escapeHtml(text)}</div>`;
  setMessageTime(el);
  chatWindow.appendChild(el);
  scrollToBottom();
}

// ============================================================
// Real-Time SSE Streaming Form Submission Handler
// ============================================================
let pendingWorkflow = null;

// The server rebuilds workflows from their fields. If the draft was replaced
// by typing or dictation, only the visible request should be submitted.
function matchingWorkflow() {
  return pendingWorkflow?.prompt === input.value ? pendingWorkflow.workflow : null;
}

const busyDraftNotice = "The previous task is still running. Your new request is an unsent draft.";

// Only retain a draft for a definite rejection. An interrupted response may
// already have caused an action, and is handled by reply recovery instead.
function keepUnsentDraft(message, files = [], workflow = null, conversationId = activeConversationId, target = "chat") {
  if (document.body.hidden) return;
  if (conversationId !== activeConversationId) {
    // A confirmed rejection can arrive after switching away. Keep it in
    // memory with its original chat and never recreate a deleted chat.
    if (!conversationItems.some(item => item.id === conversationId)) return;
    const draft = conversationDrafts.get(conversationId) || { message: "", files: [], cards: [], workflow: null };
    (draft.rejected ||= []).push({ message, files, workflow, target });
    conversationDrafts.set(conversationId, draft);
    return;
  }
  const restore = () => {
    if (input.value || pendingAttachedFiles.length || matchingWorkflow() || editingMessageId) return false;
    input.value = message;
    pendingAttachedFiles = files;
    pendingWorkflow = workflow && { prompt: input.value, workflow };
    renderFileChips();
    return true;
  };
  const device = target === "device";
  if (!device && restore()) return;

  // The user started another draft while waiting for the server. Keep the
  // rejected request in this view only, outside the saved conversation.
  const card = document.createElement("div");
  card.className = "history-load-error unsent-draft";
  card.setAttribute("role", "status");
  const label = document.createElement("span");
  label.textContent = (device ? "Device command didn’t start · " : "Unsent draft · ")
    + (message.slice(0, 64) || "Attachments") + (message.length > 64 ? "…" : "");
  const recover = document.createElement("button");
  recover.type = "button";
  recover.textContent = device ? "Review in Device Control" : "Restore draft";
  recover.addEventListener("click", () => {
    if (!card.isConnected || conversationId !== activeConversationId) return;
    if (device) {
      if (deviceRunBtn.disabled || deviceInstruction.value) {
        label.textContent = "Finish or clear the current device command before reviewing this one.";
        return;
      }
      deviceInstruction.value = message;
      card.remove();
      openDevicePanel();
      return;
    }
    if (!restore()) {
      label.textContent = "Send or clear your current draft before restoring this one.";
      return;
    }
    card.remove();
    input.focus();
  });
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("click", () => card.remove());
  card.append(label, recover, dismiss);
  chatWindow.appendChild(card);
}

// A proxy can leave a request open without rejecting or closing it. Reset
// the idle deadline on incoming data so a healthy long answer can continue.
function startChatReplyDeadline() {
  const controller = new AbortController();
  let timer;
  function expireChatReply() {
    controller.abort(new DOMException("Reply stopped responding", "TimeoutError"));
  }
  function reset(ms = 90_000) {
    clearTimeout(timer);
    timer = setTimeout(expireChatReply, ms);
  }
  reset();
  return { signal: controller.signal, reset, stop: () => clearTimeout(timer) };
}

composer.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (sendBtn.disabled) return;
  stopListening();
  stopSpeaking(false);

  const message = input.value.trim();
  const attachedFiles = [...pendingAttachedFiles];
  if (!message && attachedFiles.length === 0) return;
  cancelVoiceCapture();
  const submittedWorkflow = matchingWorkflow();
  pendingWorkflow = null;
  // Give each new submission one ID regardless of click, Enter or dictation.
  // Only the server can match the command to a recipient and authorize a send.
  const explicitSend = submittedWorkflow?.id === "customer_followup" && submittedWorkflow.sendNow === true;
  const messageCommand = !submittedWorkflow && !editingMessageId && !attachedFiles.length && isMessagingRequest(message);
  const whatsAppSendId = explicitSend || messageCommand ? whatsAppSubmissionId(message) : undefined;

  let editedElement = null;
  const editedMessageId = editingMessageId;
  const generation = historyGeneration;
  const conversationId = activeConversationId;
  if (editingMessageId) {
    if (editingConversationId !== activeConversationId || !editingMessageElement?.isConnected) {
      addErrorMessage("This message is no longer in the active chat. Select it again to edit.");
      cancelMessageEdit(false);
      return;
    }
    sendBtn.disabled = true;
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(activeConversationId)}/edit`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: editingMessageId, content: message }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) {
        showLogin();
        throw new Error("Sign in again before editing this message.");
      }
      if (generation !== historyGeneration) return;
      if (response.status === 409 && data?.code === "CHAT_BUSY") {
        watchChatWork(conversationId, generation, false, null, "Your edit is unsent. Waiting for the previous task to finish.");
        return;
      }
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not edit this message.");
      editedElement = editingMessageElement;
      const renderedMessages = [...chatWindow.querySelectorAll(".msg")];
      const editIndex = renderedMessages.indexOf(editedElement);
      if (editIndex < 0) throw new Error("The message disappeared before the edit could be shown.");
      renderedMessages.slice(editIndex + 1).forEach((element) => element.remove());
      chatWindow.querySelectorAll(".chat-approval-card").forEach(card => {
        card.textContent = "This pending action was cancelled when the chat was edited.";
      });
      editedElement.querySelector(".bubble").textContent = message;
      setMessageTime(editedElement, data.message?.at);
      cancelMessageEdit(false);
    } catch (error) {
      if (generation === historyGeneration) {
        addErrorMessage(error.message || "Could not edit this message.");
        sendBtn.disabled = false;
      }
      return;
    }
  }

  // Clear input and files
  const userElement = editedElement || addUserMessage(message || `[Attached ${attachedFiles.length} file(s)]`);
  const clientTurnId = globalThis.crypto?.randomUUID?.();
  if (clientTurnId) userElement.dataset.clientTurnId = clientTurnId;
  detectAndLaunchImmediate(message);
  input.value = "";
  pendingAttachedFiles = [];
  renderFileChips();
  sendBtn.disabled = true;

  // Another tab can start work between our last refresh and this send.
  // Leave a rejected request for review, without resubmitting it automatically.
  function restoreBusyDraft(status, data) {
    if (status !== 409 || data?.code !== "CHAT_BUSY") return false;
    if (generation !== historyGeneration) {
      if (!editedElement) keepUnsentDraft(message, attachedFiles, explicitSend ? null : submittedWorkflow, conversationId);
      return true;
    }
    if (editedElement) {
      // The separate edit already succeeded. Do not submit it as a new message.
      delete editedElement.dataset.clientTurnId;
      addErrorMessage("Your edit was saved, but SIA couldn’t run it while another task was in progress.");
    } else {
      userElement.remove();
      keepUnsentDraft(message, attachedFiles, explicitSend ? null : submittedWorkflow);
    }
    watchChatWork(conversationId, generation, false, null, editedElement ? "" : busyDraftNotice);
    return true;
  }

  function recoverMissingReply() {
    addErrorMessage("The reply was interrupted. Check the chat or device before retrying. SIA won’t repeat the task.", clientTurnId);
    if (clientTurnId) watchChatWork(conversationId, generation, true);
  }

  // 1. Council of AI Consensus Path
  if (isConsensusModeActive && !submittedWorkflow?.action && !messageCommand) {
    const thinkingEl = addThinking();
    const deadline = startChatReplyDeadline();
    let responseReceived = false;
    try {
      const res = await postInConversation(conversationId, "/api/chat/consensus", {
        method: "POST",
        signal: deadline.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, files: attachedFiles, workflow: submittedWorkflow, conversationId, editedMessageId, clientTurnId }),
      });
      if (res.headers?.get?.("X-SIA-Memory") === "pending") showMemorySyncStatus("degraded");
      const data = await res.json();
      if (res.ok && (typeof data?.answer !== "string" || !data.answer.trim())) {
        throw new Error("Missing Council reply");
      }
      responseReceived = true;
      thinkingEl.remove();
      if (!res.ok && restoreBusyDraft(res.status, data)) return;
      if (generation !== historyGeneration) return;
      if (data.userMessageAt) setMessageTime(userElement, data.userMessageAt);
      if (data.userMessageId) {
        userElement.dataset.messageId = data.userMessageId;
        delete userElement.dataset.clientTurnId;
      }
      if (!attachedFiles.length) enableMessageEdit(userElement, data.userMessageId);

      if (!res.ok) {
        addErrorMessage(data.error || "Consensus deliberation failed.");
        return;
      }

      // Render Consensus Master Answer + Perspective Cards
      const consensusCardHtml = data.synthesisUnavailable ? "" : renderConsensusPerspectives(data.perspectives);
      addAssistantMessage(data.answer, data.routing, true, [], false, null, { id: data.assistantMessageId, at: data.assistantMessageAt, mediaIntent: data.mediaIntent });
      if (data.mediaIntent) openMediaStudioFromIntent(data.mediaIntent).catch(() => {});
      refreshConversationList().catch(() => {});

      // Append perspectives below the message
      const lastMsgBubble = chatWindow.lastElementChild?.querySelector(".bubble");
      if (lastMsgBubble && consensusCardHtml) {
        const persContainer = document.createElement("div");
        persContainer.innerHTML = consensusCardHtml;
        lastMsgBubble.appendChild(persContainer);
      }
    } catch (err) {
      thinkingEl.remove();
      if (generation !== historyGeneration) return;
      if (!responseReceived) recoverMissingReply();
      else addErrorMessage("Consensus error: " + err.message);
    } finally {
      deadline.stop();
      if (generation === historyGeneration && !chatWorkWatch) {
        sendBtn.disabled = false;
        input.focus();
      }
    }
    return;
  }

  // 2. Real-Time SSE Token & Reasoning Streaming Path
  let forceCategory = null;
  let forceModel = null;
  const selectedVal = overrideSelect.value || null;
  if (selectedVal) {
    if (selectedVal.startsWith("model:")) {
      forceModel = selectedVal.slice(6);
    } else {
      forceCategory = selectedVal;
    }
  }

  // Create stream placeholder element in chatWindow
  const streamMsgEl = document.createElement("div");
  streamMsgEl.className = "msg assistant streaming-msg";
  if (clientTurnId) streamMsgEl.dataset.clientTurnId = clientTurnId;
  streamMsgEl.innerHTML = `
    <div class="msg-meta">
      <div class="route-chip stream-route-chip" style="--route-color:var(--accent)">
        <span class="dot"></span>
        <span class="model-name">Waiting for SIA…</span>
      </div>
      <button class="speak-btn" type="button" title="Read aloud" style="display:none;">
        ${getSpeakerIcon(false)}
      </button>
      <button class="copy-response-btn" type="button" title="Copy response" aria-label="Copy response" style="display:none;">⧉ Copy</button>
      <button class="download-response-btn" type="button" title="Download response as Markdown" aria-label="Download response as a Markdown file" style="display:none;">⇩ .md</button>
    </div>
    <div class="bubble" style="--route-color:var(--accent)">
      <div class="bubble-text"><span class="streaming-cursor"></span></div>
    </div>
  `;

  chatWindow.appendChild(streamMsgEl);
  scrollToBottom();

  const bubbleText = streamMsgEl.querySelector(".bubble-text");
  const routeChip = streamMsgEl.querySelector(".stream-route-chip");
  const modelNameSpan = streamMsgEl.querySelector(".model-name");
  const speakBtn = streamMsgEl.querySelector(".speak-btn");
  const copyResponseBtn = streamMsgEl.querySelector(".copy-response-btn");
  const downloadResponseBtn = streamMsgEl.querySelector(".download-response-btn");

  let accumulatedContent = "";
  attachResponseCopyButton(copyResponseBtn, () => accumulatedContent);
  let streamSentenceBuffer = "";
  let streamedSpeechQueued = false;
  const streamSpeechId = currentTtsRequestId;
  let streamFailure = "";
  let streamFinished = false;
  let renderFrame = null;
  function queueStreamRender() {
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      if (streamFinished || streamFailure || generation !== historyGeneration || !streamMsgEl.isConnected) return;
      bubbleText.innerHTML = formatMarkdown(accumulatedContent) + '<span class="streaming-cursor"></span>';
      scrollToBottom();
    });
  }
  let currentRouting = { modelLabel: "Sia", category: "general" };
  let pcWaitTimer;
  function stopPcWait() {
    if (pcWaitTimer == null) return;
    clearInterval(pcWaitTimer);
    pcWaitTimer = null;
    modelNameSpan.textContent = "SIA";
  }

  const deadline = startChatReplyDeadline();
  try {
    const response = await postInConversation(conversationId, "/api/chat/stream", {
      method: "POST",
      signal: deadline.signal,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        files: attachedFiles,
        forceCategory,
        forceModel,
        conversationId,
        editedMessageId,
        workflow: submittedWorkflow,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        whatsAppSendId,
        clientTurnId,
      }),
    });

    if (!response.ok) {
      const errJson = await response.json().catch(() => ({}));
      streamMsgEl.remove();
      if (restoreBusyDraft(response.status, errJson)) return;
      if (generation === historyGeneration) {
        if ([502, 503, 504].includes(response.status) && !errJson.error) {
          recoverMissingReply();
          return;
        }
        addErrorMessage(errJson.error || "Streaming request failed.");
      }
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      // The final event confirms the result. Allow a trailing memory status,
      // but never turn an already confirmed result into a lost task.
      deadline.reset(streamFinished || streamFailure ? 10_000 : 90_000);
      let packet;
      try {
        packet = await reader.read();
      } catch (error) {
        if (streamFinished || streamFailure) break;
        throw error;
      }
      const { done, value } = packet;
      if (done) break;
      if (generation !== historyGeneration) continue;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";

      // A single network read often contains many tokens. Format the
      // accumulated text once per read without delaying spoken sentences.
      let renderPending = false;
      for (const block of lines) {
        if (!block.trim()) continue;
        const eventMatch = block.match(/event:\s*([^\n]+)/);
        const dataMatch = block.match(/data:\s*([\s\S]+)/);

        if (!eventMatch || !dataMatch) continue;
        const eventName = eventMatch[1].trim();
        let eventData = {};
        try {
          eventData = JSON.parse(dataMatch[1].trim());
        } catch { continue; }

        if (eventName === "done" || eventName === "error") {
          if (eventData.userMessageId) {
            userElement.dataset.messageId = eventData.userMessageId;
            delete userElement.dataset.clientTurnId;
          }
          if (eventData.assistantMessageId) {
            streamMsgEl.dataset.messageId = eventData.assistantMessageId;
            delete streamMsgEl.dataset.clientTurnId;
          }
        }
        if (eventName === "device_wait" && eventData.target === "pc") {
          if (pcWaitTimer != null) continue;
          const since = performance.now();
          modelNameSpan.textContent = "Waiting for your PC…";
          pcWaitTimer = setInterval(() => {
            if (generation !== historyGeneration || !streamMsgEl.isConnected) return stopPcWait();
            const seconds = Math.floor((performance.now() - since) / 1000);
            modelNameSpan.textContent = "Waiting for your PC · " + seconds + "s";
          }, 1000);
          continue;
        }
        stopPcWait();
        if (eventName === "routing") {
          currentRouting = eventData;
          const category = String(eventData.category || "general");
          const safeCategory = /^[a-z0-9_-]{1,64}$/i.test(category) ? category : "general";
          modelNameSpan.textContent = `${String(eventData.modelLabel || "Sia")} · ${safeCategory.replace(/_/g, " ")}`;
          const col = `var(--route-${safeCategory}, var(--accent))`;
          routeChip.style.setProperty("--route-color", col);
          streamMsgEl.querySelector(".bubble").style.setProperty("--route-color", col);

          const isCacheHit = eventData.fromCache || eventData.category === "cached";
          if (isCacheHit) {
            let cacheBadge = routeChip.querySelector(".cache-hit-badge");
            if (!cacheBadge) {
              cacheBadge = document.createElement("span");
              cacheBadge.className = "cache-hit-badge";
              cacheBadge.style.cssText = "font-size:10px; font-weight:700; color:#5ee0c8; margin-right:4px; letter-spacing:0.4px; background:rgba(94,224,200,0.15); border:1px solid rgba(94,224,200,0.4); padding:2px 6px; border-radius:4px;";
              cacheBadge.textContent = "⚡ CACHE";
              routeChip.insertBefore(cacheBadge, modelNameSpan);
            }
          }
        } else if (eventName === "stream_done" && typeof eventData.model === "string") {
          const category = String(currentRouting?.category || "general").replace(/_/g, " ");
          const modelLabel = String(eventData.modelLabel || eventData.model);
          currentRouting = { ...(currentRouting || {}), model: eventData.model, modelLabel };
          modelNameSpan.textContent = `${modelLabel} · ${category}`;
        } else if (eventName === "media_intent") {
          addGeneratedImageLink(streamMsgEl.querySelector(".bubble"), generatedImageId(eventData));
          openMediaStudioFromIntent(eventData).catch(() => {});
        } else if (eventName === "dag_init") {
          let dagContainer = streamMsgEl.querySelector(".dag-container");
          if (!dagContainer) {
            dagContainer = document.createElement("div");
            dagContainer.className = "dag-container";
            const totalSteps = Number.isSafeInteger(eventData.totalSteps) && eventData.totalSteps >= 0 ? eventData.totalSteps : 0;
            dagContainer.innerHTML = `
              <div class="dag-header">
                <span class="dag-badge">🌐 AUTONOMOUS GOAL PLANNER</span>
                <span class="dag-step-count">${totalSteps} SUB-TASKS</span>
              </div>
              <div class="dag-steps-list"></div>
            `;
            streamMsgEl.querySelector(".bubble").prepend(dagContainer);
          }
          const stepsList = dagContainer.querySelector(".dag-steps-list");
          stepsList.innerHTML = (Array.isArray(eventData.steps) ? eventData.steps : []).map(s => `
            <div class="dag-step-item" data-step-id="${escapeHtml(s.id)}">
              <span class="dag-step-icon">⏳</span>
              <span class="dag-step-title">${escapeHtml(s.title)}</span>
            </div>
          `).join("");
          scrollToBottom();
        } else if (eventName === "dag_step") {
          const stepEl = [...streamMsgEl.querySelectorAll(".dag-step-item")].find((el) => el.dataset.stepId === String(eventData.id));
          if (stepEl) {
            const icon = eventData.status === "completed" ? "✅" : (eventData.status === "failed" ? "❌" : eventData.status === "awaiting_confirmation" ? "⏸" : "⚡");
            stepEl.querySelector(".dag-step-icon").textContent = icon;
            const status = ["running", "awaiting_confirmation", "completed", "failed", "pending"].includes(eventData.status) ? eventData.status : "running";
            stepEl.className = `dag-step-item dag-step-${status}`;
          }
          scrollToBottom();
        } else if (eventName === "agent_step" && eventData.type === "progress" && typeof eventData.content === "string") {
          const progressText = eventData.content.trim();
          if (progressText) {
            accumulatedContent += `${progressText}\n\n`;
            renderPending = true;
          }
        } else if (eventName === "token") {
          accumulatedContent += eventData.content || "";
          renderPending = true;

          // Incremental Streaming Sentence Speech Synthesis
          if (streamSpeechId === currentTtsRequestId && (autoVoiceEnabled || isLiveModeActive)) {
            streamSentenceBuffer += eventData.content || "";
            const sentenceMatch = streamSentenceBuffer.match(/^([\s\S]+?[.!?\n])(\s+[\s\S]*|$)/);
            if (sentenceMatch && sentenceMatch[1].trim().length > 8) {
              const completedSentence = sentenceMatch[1].trim();
              streamSentenceBuffer = sentenceMatch[2] || "";
              streamedSpeechQueued = true;
              enqueueStreamChunk(completedSentence, speakBtn);
            }
          }
        } else if (eventName === "steps") {
          const steps = eventData.steps || [];
          if (eventData.pendingConfirmation) {
            renderChatApprovalCard(
              streamMsgEl.querySelector(".bubble"),
              eventData.taskId,
              eventData.pendingConfirmation,
            );
          }
          for (const step of steps) {
            const res = step.result?.result || step.result;
            const url = res?.url || res?.openedUrl || (typeof res === "string" && res.startsWith("http") ? res : null);
            let safeUrl = null;
            try {
              if (typeof url === "string" && url.trim()) {
                const parsedUrl = new URL(url, window.location.href);
                if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") safeUrl = parsedUrl.href;
              }
            } catch (_) { /* Ignore malformed or unsafe action URLs. */ }
            if (safeUrl) {
              const existingChip = [...streamMsgEl.querySelectorAll("a.action-chip-link")].find((link) => link.href === safeUrl);
              if (!existingChip) {
                let actionContainer = streamMsgEl.querySelector(".action-chips-container");
                if (!actionContainer) {
                  actionContainer = document.createElement("div");
                  actionContainer.className = "action-chips-container";
                  actionContainer.style.cssText = "margin-top: 10px; display: flex; flex-wrap: wrap; gap: 8px;";
                  streamMsgEl.querySelector(".bubble").appendChild(actionContainer);
                }
                const link = document.createElement("a");
                link.href = safeUrl;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                link.className = "action-chip-link";
                link.style.cssText = "display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 8px; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; font-size: 12px; font-weight: 600; text-decoration: none; transition: all 0.2s ease;";
                link.innerHTML = `<span>🚀</span><span>Open ${escapeHtml(actionLinkLabel(res, safeUrl))}</span><span style="opacity:0.75;">↗</span>`;
                actionContainer.appendChild(link);
              }
            }
          }
        } else if (eventName === "memory_pending") {
          showMemorySyncStatus("degraded");
        } else if (eventName === "done") {
          streamFinished = true;
          if (eventData.userMessageAt) setMessageTime(userElement, eventData.userMessageAt);
          setMessageTime(streamMsgEl, eventData.assistantMessageAt);
          if (!attachedFiles.length) enableMessageEdit(userElement, eventData.userMessageId);
          accumulatedContent = eventData.answer || accumulatedContent;
          bubbleText.innerHTML = formatMarkdown(accumulatedContent);
          scrollToBottom();
          speakBtn.style.display = "inline-flex";
          copyResponseBtn.style.display = "inline-flex";
          speakBtn.addEventListener("click", () => {
            if (speakBtn.classList.contains("speaking")) stopSpeaking(false);
            else speakText(accumulatedContent, speakBtn);
          });

          // Final flush of remaining speech buffer
          if (streamSpeechId === currentTtsRequestId && (autoVoiceEnabled || isLiveModeActive)) {
            if (streamSentenceBuffer.trim().length > 0) {
              enqueueStreamChunk(streamSentenceBuffer.trim(), speakBtn);
              streamSentenceBuffer = "";
            } else if (!streamedSpeechQueued && !isPlayingQueue && speechQueue.length === 0) {
              speakText(accumulatedContent, speakBtn);
            }
          }
        } else if (eventName === "error") {
          streamFailure = eventData.error || "SIA could not finish this request.";
        }
      }
      if (renderPending && !streamFinished && !streamFailure) queueStreamRender();
    }

    stopPcWait();
    if (generation !== historyGeneration) return;
    if (!streamFinished && !streamFailure) {
      streamFailure = "The connection closed before SIA confirmed the result. Check the chat or device before retrying.";
      if (clientTurnId) {
        streamMsgEl.dataset.lostReply = "true";
        watchChatWork(conversationId, generation, true);
      }
    }
    if (streamFailure) {
      if (streamSpeechId === currentTtsRequestId && streamedSpeechQueued) stopSpeaking(false);
      accumulatedContent = "";
      modelNameSpan.textContent = "Reply interrupted";
      streamMsgEl.classList.add("error");
      setMessageTime(streamMsgEl);
      bubbleText.textContent = streamFailure;
    } else if (!accumulatedContent.trim()) {
      streamMsgEl.remove();
      addErrorMessage("SIA finished without returning a response. Please try again.");
    } else {
      // The done event rendered the final answer before the memory flush.
      streamMsgEl.dataset.downloadText = accumulatedContent;
      downloadResponseBtn.style.display = "inline-flex";
    }
    const cur = bubbleText.querySelector(".streaming-cursor");
    if (cur) cur.remove();
    refreshConversationList().catch(() => {});
  } catch (err) {
    if (generation === historyGeneration) {
      if (streamFinished && accumulatedContent.trim()) {
        // A broken connection after the final event cannot undo the result.
        bubbleText.querySelector(".streaming-cursor")?.remove();
        refreshConversationList().catch(() => {});
        return;
      }
      streamMsgEl.remove();
      if (streamSpeechId === currentTtsRequestId && streamedSpeechQueued) stopSpeaking(false);
      recoverMissingReply();
    }
  } finally {
    deadline.stop();
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    stopPcWait();
    if (generation === historyGeneration && !chatWorkWatch) {
      sendBtn.disabled = false;
      input.focus();
    }
  }
});

// ============================================================
// Device Control
// ============================================================
const deviceControlBtn = document.getElementById("device-control-btn");
const desktopPairBtn = document.getElementById("desktop-pair-btn");
const desktopPairStatus = document.getElementById("desktop-pair-status");
const desktopPairTarget = document.getElementById("desktop-pair-target");
const desktopPairCopy = document.getElementById("desktop-pair-copy");
const browserPairStatus = document.getElementById("browser-pair-status");
const deviceOverlay = document.getElementById("device-overlay");
const deviceCloseBtn = document.getElementById("device-close-btn");
const deviceForm = document.getElementById("device-form");
const deviceInstruction = document.getElementById("device-instruction");
const deviceRunBtn = document.getElementById("device-run-btn");
const deviceLog = document.getElementById("device-log");
const deviceConfirmCard = document.getElementById("device-confirm-card");
const deviceConfirmText = document.getElementById("device-confirm-text");
const deviceApproveBtn = document.getElementById("device-approve-btn");
const deviceDenyBtn = document.getElementById("device-deny-btn");

let deviceCurrentTask = null; // { taskId, pendingConfirmation }
let deviceWorkingLine = null;
let desktopPairPollTimer = null;
let desktopPairExpiry = null;
let desktopStatusVersion = 0;
let desktopPairRequest = false;

async function refreshBrowserPairStatus() {
  if (!browserPairStatus) return false;
  try {
    const response = await fetch("/api/browser-companion/status", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Browser connection status is unavailable.");
    const payload = await response.json();
    if (payload.connected) {
      browserPairStatus.className = "device-companion-status is-connected";
      browserPairStatus.textContent = "Browser companion connected. SIA can reuse your open browser tabs for website tasks.";
      return true;
    }
    browserPairStatus.className = "device-companion-status is-disconnected";
    browserPairStatus.textContent = "Browser companion disconnected. Keep this tab active while SIA reconnects. If it stays offline, open SIA Companion and choose Reconnect to SIA.";
    return false;
  } catch {
    browserPairStatus.className = "device-companion-status is-unavailable";
    browserPairStatus.textContent = "Could not check the browser companion connection.";
    return false;
  }
}

async function refreshDesktopPairStatus() {
  if (!desktopPairStatus || !desktopPairBtn || desktopPairRequest) return false;
  const version = ++desktopStatusVersion;
  const pairingCommandActive = () => desktopPairStatus.dataset.pairCommandActive === "true";
  const showDisconnectedStatus = () => {
    if (pairingCommandActive()) return;
    desktopPairStatus.hidden = false;
    desktopPairStatus.textContent = "The PC companion is disconnected. A paired PC reconnects automatically when online. Pair only for first setup or if your saved connection was reset.";
  };
  try {
    const response = await fetch("/api/desktop-companion/status", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (version !== desktopStatusVersion) return false;
    if (!response.ok) {
      if (response.status === 401) {
        clearDesktopPairCommand();
        desktopPairTarget.textContent = "";
        desktopPairBtn.textContent = "Pair this PC";
        desktopPairBtn.disabled = false;
        desktopPairStatus.hidden = false;
        desktopPairStatus.textContent = "SIA sign-in is required to check or pair this PC.";
        return false;
      }
      throw new Error("Desktop status unavailable");
    }
    const payload = await response.json();
    if (version !== desktopStatusVersion) return false;
    desktopPairBtn.disabled = false;
    desktopPairTarget.textContent = payload.connected
      ? (payload.deviceName ? "Connected PC · " + payload.deviceName : "A PC is connected. This companion did not report its name.")
      : "";
    if (pairingCommandActive() && (!payload.connected || !payload.pairingId || payload.pairingId !== desktopPairStatus.dataset.pairingId)) {
      desktopPairBtn.textContent = "New pairing command";
      return Boolean(payload.connected);
    }
    if (payload.connected) {
      if (pairingCommandActive()) clearDesktopPairCommand();
      desktopPairStatus.hidden = true;
      desktopPairBtn.textContent = "Pair another PC";
      return true;
    }
    desktopPairBtn.textContent = "Pair this PC";
    showDisconnectedStatus();
    return false;
  } catch {
    if (version !== desktopStatusVersion) return false;
    desktopPairTarget.textContent = "Could not check which PC is connected.";
    desktopPairBtn.textContent = pairingCommandActive() ? "New pairing command" : "Pair this PC";
    desktopPairBtn.disabled = false;
    if (!pairingCommandActive()) desktopPairStatus.hidden = true;
    return false;
  }
}

function clearDesktopPairCommand() {
  clearTimeout(desktopPairExpiry);
  desktopPairStatus.dataset.pairCommandActive = "false";
  delete desktopPairStatus.dataset.pairingId;
  desktopPairStatus.textContent = "";
  desktopPairCopy.hidden = true;
  desktopPairCopy.textContent = "Copy command";
}

function startDesktopPairStatusPolling() {
  if (desktopPairPollTimer) return;
  refreshDesktopPairStatus();
  refreshBrowserPairStatus();
  desktopPairPollTimer = setInterval(async () => {
    await Promise.all([refreshDesktopPairStatus(), refreshBrowserPairStatus()]);
  }, 1500);
}

function stopDesktopPairStatusPolling() {
  if (desktopPairPollTimer) clearInterval(desktopPairPollTimer);
  desktopPairPollTimer = null;
}

function openDevicePanel() {
  if (!deviceOverlay) return;
  cancelVoiceCapture(micBtn);
  deviceOverlay.hidden = false;
  startDesktopPairStatusPolling();
  deviceInstruction.focus();
}

function closeDevicePanel() {
  if (!deviceOverlay) return;
  cancelVoiceCapture(deviceMicBtn);
  deviceOverlay.hidden = true;
  stopDesktopPairStatusPolling();
}

function deviceLogLine(text, kind = "info") {
  const line = document.createElement("div");
  line.className = `device-log-line device-log-${kind}`;
  line.textContent = text;
  deviceLog.appendChild(line);
  deviceLog.scrollTop = deviceLog.scrollHeight;
  return line;
}

function clearDeviceWorkingLine() {
  if (!deviceWorkingLine) return;
  deviceWorkingLine.remove();
  deviceWorkingLine = null;
}

function describeStep(step) {
  switch (step.type) {
    case "action": {
      const ok = step.result && step.result.ok;
      const suffix = ok ? "✓" : `✗ ${step.result?.error || "failed"}`;
      const paramsStr = step.params && Object.keys(step.params).length ? ` ${JSON.stringify(step.params)}` : "";
      return { text: `${step.action}${paramsStr} ${suffix}`, kind: ok ? "ok" : "error" };
    }
    case "action_denied":
      return { text: `${step.action} — denied by you, skipped`, kind: "denied" };
    case "confirmation_needed":
      return { text: `${step.action} needs your approval…`, kind: "pending" };
    case "progress":
      return { text: step.content || "SIA is working through this step…", kind: "info" };
    case "final":
      return { text: step.content, kind: "final" };
    case "error":
      return { text: step.content, kind: "error" };
    default:
      return { text: JSON.stringify(step), kind: "info" };
  }
}

// Renders only the log entries the panel hasn't already shown, so calling
// this after every command/confirm response never duplicates lines.
function renderNewLogEntries(log) {
  const alreadyShown = Number(deviceLog.dataset.shown || 0);
  for (let i = alreadyShown; i < log.length; i++) {
    const { text, kind } = describeStep(log[i]);
    deviceLogLine(text, kind);
  }
  deviceLog.dataset.shown = String(log.length);
}

function confirmationDescription(pending) {
  const p = pending?.params || {};
  if (pending?.action === "add_to_cart") {
    const item = p.item || "the selected item";
    const store = p.store ? " at " + p.store : "";
    const prompt = "Add " + (p.quantity || 1) + " × " + item + store + " to your cart?";
    return [pending.comparison, prompt, "This stops before checkout."].filter(Boolean).join("\n\n");
  }
  if (pending?.action === "send_whatsapp_message") {
    const recipient = p.number
      ? `${p.to || "the selected contact"} (+${String(p.number).replace(/\D/g, "")})`
      : p.to || "the selected contact";
    return `Send this WhatsApp message to ${recipient}?\n\n“${p.message || ""}”`;
  }
  if (pending?.action === "submit_order") {
    const quantity = Number.isInteger(Number(p.quantity)) ? Number(p.quantity) : 1;
    return [
      `Submit this purchase?`,
      `Store: ${p.store || "not provided"}`,
      `Item: ${quantity} × ${p.item || "not provided"}`,
      `Total: ${p.total || "not provided"}`,
      `Deliver to: ${p.deliverySummary || "not provided"}`,
      `Payment: ${p.paymentSummary || "not provided"}`,
      `Final button: ${p.buttonText || "not provided"}`,
    ].join("\n");
  }
  if (pending?.action === "send_instagram_message") {
    return [`Send this Instagram message?`, `To: ${p.username || "not provided"}`, `Message: ${p.message || "not provided"}`].join("\n");
  }
  if (pending?.action === "place_call") {
    return `Place a call to ${p.to || "the provided number"}?`;
  }
  if (pending?.action === "window_control" && String(p.action || "").toLowerCase() === "close") {
    return `Close ${p.title ? `the “${p.title}” window` : "the active window"}? SIA will request a graceful close; unsaved work may prevent it.`;
  }
  if (pending?.action === "close_app") {
    return `Close ${p.app || "this application"} gracefully? Unsaved work may prevent it from closing.`;
  }
  if (pending?.action === "ui_press_key" && /(?:^|\+)\s*(?:enter|return)$/i.test(String(p.key || ""))) {
    return `Press ${p.key} in the active app? This may submit a form or send content. Review the current screen before approving.`;
  }
  if (pending?.action === "ui_click" && p.buttonText) {
    return `Click “${p.buttonText}”? This control may send, publish, submit, or delete something. Review the current screen before approving.`;
  }
  const paramsStr = Object.keys(p).length ? ` — ${JSON.stringify(p)}` : "";
  return `Approve "${pending.action}"${paramsStr}?`;
}

function showConfirmCard(pending) {
  deviceConfirmText.textContent = confirmationDescription(pending);
  deviceConfirmCard.hidden = false;
}

function hideConfirmCard() {
  deviceConfirmCard.hidden = true;
}

function setDeviceBusy(busy) {
  deviceRunBtn.disabled = busy;
  deviceInstruction.disabled = busy;
  if (deviceMicBtn) deviceMicBtn.disabled = busy;
  for (const button of document.querySelectorAll(".tactical-btn")) button.disabled = busy;
}

function resetDevicePanel() {
  deviceCurrentTask = null;
  clearDeviceWorkingLine();
  deviceLog.replaceChildren();
  deviceLog.dataset.shown = "0";
  deviceInstruction.value = "";
  deviceApproveBtn.disabled = false;
  deviceDenyBtn.disabled = false;
  hideConfirmCard();
  setDeviceBusy(false);
}

// Use the same IDs as history. A poll can repeat the prompt or arrive
// after the initial history page, and the panel already speaks the reply.
function showSavedDeviceTurn(snapshot, instruction) {
  if (!snapshot.conversationId || snapshot.conversationId !== activeConversationId) return;
  if (!snapshot.userMessageId && !snapshot.assistantMessageId) return;
  const shown = new Set([...chatWindow.querySelectorAll(".msg[data-message-id]")].map(el => el.dataset.messageId));
  if (instruction && snapshot.userMessageId && !shown.has(snapshot.userMessageId)) {
    addUserMessage(instruction, { id: snapshot.userMessageId, at: snapshot.userMessageAt, editable: true });
  }
  if (snapshot.finalAnswer && snapshot.assistantMessageId && !shown.has(snapshot.assistantMessageId)) {
    addAssistantMessage(snapshot.finalAnswer, { category: "device_control", modelLabel: "Device Control" }, false,
      [], false, null, { id: snapshot.assistantMessageId, at: snapshot.assistantMessageAt, mediaIntent: snapshot.mediaIntent });
    refreshConversationList().catch(error => console.warn("Could not refresh the chat list:", error.message));
  }
}

function applyTaskSnapshot(snapshot, instruction = deviceCurrentTask?.submittedInstruction) {
  deviceCurrentTask = { ...snapshot, submittedInstruction: instruction };
  showSavedDeviceTurn(snapshot, instruction);
  if (snapshot.statusLost) deviceLog.dataset.shown = "0";
  renderNewLogEntries(snapshot.log || []);
  const stillRunning = snapshot.status === "running";
  if (stillRunning && !deviceWorkingLine) {
    deviceWorkingLine = deviceLogLine("SIA is working on this task…", "pending");
  } else if (!stillRunning && deviceWorkingLine) {
    clearDeviceWorkingLine();
  }

  if (snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation) {
    showConfirmCard(snapshot.pendingConfirmation);
    const p = snapshot.pendingConfirmation;
    speakDeviceReply(confirmationDescription(p));
  } else {
    hideConfirmCard();
    if (snapshot.status === "done" && snapshot.finalAnswer) {
      speakDeviceReply(snapshot.finalAnswer);
    } else if (snapshot.status === "error" && snapshot.finalAnswer) {
      speakDeviceReply(snapshot.finalAnswer);
    }
  }

  const running = snapshot.status === "running" || snapshot.status === "awaiting_confirmation";
  setDeviceBusy(running);
}

// Speaks a device-agent reply out loud. Reuses the app's existing TTS
// pipeline (speakText — ElevenLabs if configured, free browser
// speechSynthesis otherwise) so device replies sound consistent with the
// rest of the app, but always speaks regardless of the general "Voice
// Output" auto-speak toggle — you asked for this out loud, you should
// hear the answer.
function speakDeviceReply(text) {
  if (!text) return;
  try {
    speakText(text);
  } catch (err) {
    console.warn("Couldn't speak device reply:", err);
  }
}

const DEVICE_TASK_POLL_INTERVAL_MS = 650;
// Submit a decision once. A failed response can mean the action already
// happened, so reconnect using read-only task status even after a conflict.
async function submitApprovalDecision(decision, isCurrent, onWait) {
  let response, result;
  try {
    response = await postInConversation(decision.conversationId, "/api/device/confirm", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(decision),
      signal: globalThis.AbortSignal?.timeout?.(30000),
    });
    if (response.headers?.get?.("X-SIA-Memory") === "pending") showMemorySyncStatus("degraded");
    result = await response.json();
  } catch { /* Check the original task below. */ }
  if (!isCurrent()) return;
  if (response?.status === 401) { showLogin(); return; }
  if (response?.ok && validTaskStatus(result)) return result;
  if (response?.status === 429 || response?.status === 403) {
    throw new Error(result?.error || "SIA could not accept this decision right now.");
  }
  onWait("Checking whether SIA received your decision…");
  const status = await pollDeviceTask(decision.taskId, {
    reviewChat: decision.conversationId, isCurrent, onWait, onUpdate: () => {},
  });
  if (!isCurrent() || !status) return;
  if (status.status === "awaiting_confirmation" && status.pendingConfirmation.confirmationId === decision.confirmationId) {
    throw new Error("SIA is still waiting for your decision. Please review the action again.");
  }
  return status;
}

function validTaskStatus(snapshot) {
  return ["running", "done", "error"].includes(snapshot?.status)
    || (snapshot?.status === "awaiting_confirmation" && Boolean(snapshot.pendingConfirmation?.confirmationId));
}

async function pollDeviceTask(taskId, {
  isCurrent = () => deviceCurrentTask?.taskId === taskId && deviceCurrentTask.status === "running",
  onUpdate = applyTaskSnapshot,
  onWait = text => deviceLogLine(text, "info"),
  onStatusLost = null,
  reviewChat = null,
} = {}) {
  // New servers wait for the next result on the status read itself. Keep
  // local pacing for older servers, review requests and network errors.
  let retryDelay = DEVICE_TASK_POLL_INTERVAL_MS;
  let delayBeforeRead = false;
  let failures = 0;
  const query = reviewChat ? "?review=1&conversationId=" + encodeURIComponent(reviewChat) : "";

  function stopPolling(canRecover) {
    if (!isCurrent()) return;
    if (canRecover && onStatusLost) return onStatusLost();
    // Approval checks don't have a new turn ID. Never assume a decision
    // succeeded or send it a second time when the status is unavailable.
    const finalAnswer = "SIA lost the task status. Check the device before retrying so an action is not repeated.";
    const lost = {
      taskId, statusLost: true, status: "error", finalAnswer, pendingConfirmation: null,
      log: [{ type: "error", content: finalAnswer }],
    };
    onUpdate(lost);
    return lost;
  }

  while (isCurrent()) {
    if (delayBeforeRead) await new Promise((resolve) => setTimeout(resolve, retryDelay));
    delayBeforeRead = true;
    if (!isCurrent()) return;
    let snapshot;
    try {
      const response = await fetch(`/api/device/task/${encodeURIComponent(taskId)}` + query, {
        credentials: "same-origin",
        cache: "no-store",
        headers: reviewChat ? {} : { "X-SIA-Wait-For-Update": "1" },
        signal: globalThis.AbortSignal?.timeout?.(15000),
      });
      if (!isCurrent()) return;
      if (response.status === 401) {
        showLogin();
        return;
      }
      if (response.status === 400 || response.status === 403) return stopPolling(false);
      if (response.status === 404 || response.status === 410) return stopPolling(true);
      if (!response.ok) throw new Error("Task status is temporarily unavailable.");
      snapshot = await response.json();
      const matches = snapshot?.taskId === taskId || (reviewChat && snapshot?.reviewedFrom === taskId && snapshot.taskId);
      if (!matches || !validTaskStatus(snapshot)) {
        throw new Error("Invalid task status.");
      }
      delayBeforeRead = response.headers?.get?.("X-SIA-Waited") !== "1";
      retryDelay = DEVICE_TASK_POLL_INTERVAL_MS;
      failures = 0;
    } catch {
      if (!isCurrent()) return;
      if (++failures >= 3) return stopPolling(true);
      retryDelay = Math.min(Math.round(retryDelay * 1.7), 5000);
      if (failures === 1) {
        onWait("SIA is still checking this task and will reconnect automatically.");
      }
      continue;
    }
    if (!isCurrent()) return;
    onUpdate(snapshot);
    if (snapshot.status !== "running") return snapshot;
  }
}

if (deviceControlBtn) {
  deviceControlBtn.addEventListener("click", openDevicePanel);
}
if (desktopPairBtn) desktopPairBtn.addEventListener("click", async () => {
  if (desktopPairRequest) return;
  desktopPairRequest = true;
  ++desktopStatusVersion;
  desktopPairBtn.disabled = true;
  clearDesktopPairCommand();
  try {
    const response = await fetch("/api/desktop-companion/pair", { method: "POST", credentials: "same-origin" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Pairing could not start.");
    desktopPairStatus.hidden = false;
    if (!payload.pairingId || !payload.command) throw new Error("SIA could not issue a pairing command. Reload and try again.");
    desktopPairStatus.textContent = "On the computer you want SIA to control, open PowerShell in the installed SIA folder. Run this private command within five minutes.";
    const code = document.createElement("code");
    code.textContent = payload.command;
    desktopPairStatus.append(code, "Pairing switches every signed-in session to this computer. The previous PC will need a new pairing command to reconnect.");
    desktopPairStatus.dataset.pairCommandActive = "true";
    desktopPairStatus.dataset.pairingId = payload.pairingId;
    desktopPairCopy.hidden = false;
    desktopPairBtn.textContent = "New pairing command";
    desktopPairExpiry = setTimeout(() => {
      clearDesktopPairCommand();
      desktopPairStatus.textContent = "Pairing command expired. Request a new one to continue.";
      desktopPairBtn.textContent = "Pair this PC";
    }, 5 * 60_000);
  } catch (error) {
    desktopPairStatus.hidden = false;
    desktopPairStatus.textContent = error.message;
    desktopPairBtn.textContent = "Retry pairing";
  } finally {
    desktopPairRequest = false;
    desktopPairBtn.disabled = false;
  }
});
if (desktopPairCopy) desktopPairCopy.addEventListener("click", async () => {
  const code = desktopPairStatus.querySelector("code");
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code.textContent);
    if (code.isConnected) desktopPairCopy.textContent = "Copied";
  } catch {
    if (code.isConnected) desktopPairCopy.textContent = "Select and copy manually";
  }
});
if (deviceCloseBtn) {
  deviceCloseBtn.addEventListener("click", closeDevicePanel);
}

async function executeDeviceInstruction(instruction) {
  if (!instruction || deviceRunBtn.disabled || chatWorkWatch) return;
  cancelVoiceCapture();
  const generation = historyGeneration;
  const conversationId = activeConversationId;
  const clientTurnId = globalThis.crypto?.randomUUID?.();

  function recoverDeviceReply() {
    if (generation !== historyGeneration || conversationId !== activeConversationId) return;
    deviceCurrentTask = null;
    clearDeviceWorkingLine();
    if (clientTurnId) {
      deviceWorkingLine = deviceLogLine("Checking the saved result without repeating the action…", "pending");
      watchChatWork(conversationId, generation, true, clientTurnId);
      return;
    }
    deviceLogLine("Connection lost. Check this chat's history before repeating the action.", "error");
    setDeviceBusy(false);
  }

  clearDeviceWorkingLine();
  deviceLog.innerHTML = "";
  deviceLog.dataset.shown = "0";
  hideConfirmCard();
  deviceLogLine(`> ${instruction}`, "user");
  deviceWorkingLine = deviceLogLine("SIA is starting this task…", "pending");
  setDeviceBusy(true);

  try {
    const res = await postInConversation(conversationId, "/api/device/command", {
      method: "POST",
      credentials: "same-origin",
      signal: globalThis.AbortSignal?.timeout?.(30_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction, background: true, waitForResult: true, conversationId, clientTurnId,
        whatsAppSendId: whatsAppSubmissionId(instruction) }),
    });
    if (generation !== historyGeneration && res.status !== 409) return;
    if (res.status === 401) {
      clearDeviceWorkingLine();
      setDeviceBusy(false);
      showLogin();
      return;
    }
    if (res.headers?.get?.("X-SIA-Memory") === "pending") showMemorySyncStatus("degraded");
    // A proxy can reject a command with an HTML page. A definite rejection
    // must not initiate recovery for an action that never started.
    const data = await res.json().catch(error => {
      if (res.status >= 400 && res.status < 500) return null;
      throw error;
    });
    if (generation !== historyGeneration) {
      if (res.status === 409 && data?.code === "CHAT_BUSY") {
        keepUnsentDraft(instruction, [], null, conversationId, "device");
      }
      return;
    }
    if (!res.ok) {
      if ([502, 503, 504].includes(res.status) && !data?.error) throw new Error("Device reply unavailable");
      clearDeviceWorkingLine();
      if (res.status === 409 && data?.code === "CHAT_BUSY") {
        deviceLogLine("This command didn’t start. Check the previous result in chat before trying again.", "info");
        watchChatWork(conversationId, generation);
        return;
      }
      deviceLogLine(data?.error || (res.status === 403 ? "Access denied for this device action." : "Device request failed (" + res.status + ")."), "error");
      setDeviceBusy(false);
      return;
    }

    if (data.mediaIntent) {
      clearDeviceWorkingLine();
      showSavedDeviceTurn(data, instruction);
      const logKind = data.status === "error" ? "error" : "final";
      deviceLogLine(data.finalAnswer || "I routed this request to SIA Media Studio.", logKind);
      deviceInstruction.value = "";
      setDeviceBusy(false);
      await openMediaStudioFromIntent(data.mediaIntent);
      return;
    }

    if (!validTaskStatus(data) || (["running", "awaiting_confirmation"].includes(data.status) && !data.taskId)) {
      return recoverDeviceReply();
    }
    applyTaskSnapshot(data, instruction);
    if (data.status === "running") {
      const result = await pollDeviceTask(data.taskId, { onStatusLost: recoverDeviceReply });
      if (!result) return;
    }
    if (generation === historyGeneration && deviceCurrentTask?.status !== "awaiting_confirmation") {
      deviceInstruction.value = "";
    }
  } catch {
    recoverDeviceReply();
  }
}

if (deviceForm) {
  deviceForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const instruction = deviceInstruction.value.trim();
    if (instruction) {
      executeDeviceInstruction(instruction);
    }
  });
}

// Tactical Quick-Action Grid Listeners
document.querySelectorAll(".tactical-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const action = btn.dataset.action;
    if (action) {
      deviceInstruction.value = action;
      executeDeviceInstruction(action);
    }
  });
});

async function respondToConfirmation(approved) {
  if (!deviceCurrentTask?.pendingConfirmation || deviceApproveBtn.disabled || deviceDenyBtn.disabled) return;
  const generation = historyGeneration;
  const task = deviceCurrentTask;
  const isCurrent = () => generation === historyGeneration && task === deviceCurrentTask;
  deviceApproveBtn.disabled = true;
  deviceDenyBtn.disabled = true;
  clearDeviceWorkingLine();
  deviceWorkingLine = deviceLogLine(approved ? "Continuing the approved task…" : "Stopping the task…", "pending");

  try {
    const data = await submitApprovalDecision({
      taskId: task.taskId,
      confirmationId: task.pendingConfirmation.confirmationId,
      approved,
      conversationId: task.conversationId || activeConversationId,
    }, isCurrent, text => {
      if (deviceWorkingLine) deviceWorkingLine.textContent = text;
    });
    if (!isCurrent() || !data) return;

    applyTaskSnapshot(data);
    if (data.status === "running" && data.taskId) {
      await pollDeviceTask(data.taskId);
    }
    if (generation === historyGeneration && deviceCurrentTask?.status !== "awaiting_confirmation") {
      deviceInstruction.value = "";
    }
  } catch (err) {
    if (generation !== historyGeneration) return;
    clearDeviceWorkingLine();
    deviceLogLine(err.message || "Couldn't check that decision.", "error");
  } finally {
    if (generation === historyGeneration) {
      deviceApproveBtn.disabled = false;
      deviceDenyBtn.disabled = false;
    }
  }
}

if (deviceApproveBtn) {
  deviceApproveBtn.addEventListener("click", () => respondToConfirmation(true));
}
if (deviceDenyBtn) {
  deviceDenyBtn.addEventListener("click", () => respondToConfirmation(false));
}

// -------------------------------------------------------------
// Device Control voice input uses the same cross-browser recorder as chat.
// -------------------------------------------------------------
const deviceMicBtn = document.getElementById("device-mic-btn");
if (deviceMicBtn) {
  deviceMicBtn.title = "Record a device instruction. SIA starts it automatically after you finish speaking.";
  deviceMicBtn.addEventListener("click", () => toggleVoiceCapture(deviceMicBtn, async (transcript) => {
    const command = SiaVoiceActivity.stripWakePrefix(transcript);
    if (!command) {
      deviceLogLine("I heard my name. Please say the task you want me to do.", "info");
      return;
    }
    const existing = deviceInstruction.value.trim();
    deviceInstruction.value = existing ? existing + " " + command : command;
    if (existing || deviceRunBtn.disabled || chatWorkWatch) {
      deviceLogLine("I added your words to the instruction. Review it before pressing Run.", "info");
      deviceInstruction.focus();
      return;
    }
    await executeDeviceInstruction(command);
  }));
}

document.getElementById("chat-voice-cancel")?.addEventListener("click", () => cancelVoiceCapture(micBtn));
document.getElementById("device-voice-cancel")?.addEventListener("click", () => cancelVoiceCapture(deviceMicBtn));

// ============================================================
// Starter Action Chips Handler
// ============================================================
const workflowDialog = document.getElementById("workflow-dialog");
const workflowSelect = document.getElementById("workflow-select");
const workflowForm = document.getElementById("workflow-form");
const workflowRun = document.getElementById("workflow-run");
const workflowError = document.getElementById("workflow-error");
const workflowFileInput = document.getElementById("workflow-files");
const workflowFileStatus = document.getElementById("workflow-file-status");
let workflowFiles = [];
let workflowFileLoad = null;

function resetWorkflowFiles() {
  workflowFileLoad = null;
  workflowFiles = [];
  workflowFileInput.value = "";
  workflowFileStatus.textContent = "";
  workflowRun.disabled = false;
}

function resetWorkflowDraft() {
  if (!workflowDialog) return;
  pendingWorkflow = null;
  resetWorkflowFiles();
  workflowForm.reset();
  if (workflowDialog.open) workflowDialog.close();
  renderWorkflowFields();
}

function renderWorkflowFields() {
  if (!workflowDialog) return;
  const definition = SiaWorkflows.workflows.find(item => item.id === workflowSelect.value);
  if (!definition) return;
  const fields = document.getElementById("workflow-fields");
  fields.replaceChildren();
  workflowRun.textContent = definition.id === "customer_followup" ? "Send WhatsApp" : "Start workflow";
  document.getElementById("workflow-description").textContent = definition.description;
  document.getElementById("workflow-attachments").hidden = definition.files === "none";
  workflowError.textContent = "";
  resetWorkflowFiles();
  for (const field of definition.fields) {
    const label = document.createElement("label");
    label.textContent = field.label;
    const control = document.createElement(field.multiline ? "textarea" : "input");
    control.name = field.key;
    control.required = true;
    control.maxLength = field.max;
    label.append(control);
    if (definition.id === "customer_followup" && field.key === "recipient") {
      const destination = document.createElement("small");
      destination.setAttribute("aria-live", "polite");
      control.addEventListener("input", () => {
        const value = control.value.trim();
        try { destination.textContent = value ? "Sending to " + SiaWorkflows.followUpRecipient(value) : ""; }
        catch (error) { destination.textContent = error.message; }
      });
      label.append(destination);
    }
    fields.append(label);
  }
}

if (workflowDialog) {
  for (const definition of SiaWorkflows.workflows) {
    const option = document.createElement("option");
    option.value = definition.id;
    option.textContent = definition.title;
    workflowSelect.append(option);
  }
  renderWorkflowFields();
  document.getElementById("workflows-btn").addEventListener("click", () => {
    workflowError.textContent = "";
    workflowDialog.showModal();
  });
  document.getElementById("workflow-close").addEventListener("click", () => workflowDialog.close());
  workflowDialog.addEventListener("close", () => {
    if (workflowFileLoad) resetWorkflowFiles();
    document.getElementById("workflows-btn").focus();
  });
  workflowSelect.addEventListener("change", renderWorkflowFields);
  document.getElementById("workflow-clear-files").addEventListener("click", resetWorkflowFiles);
  workflowFileInput.addEventListener("change", async () => {
    const selected = [...workflowFileInput.files];
    const scope = inputScope;
    const loading = workflowFileLoad = {};
    workflowFiles = [];
    workflowError.textContent = "";
    workflowRun.disabled = true;
    workflowFileStatus.textContent = "Reading source files…";
    try {
      if (selected.length > 5) throw new Error("Attach no more than five files.");
      const ready = [];
      for (const file of selected) {
        if (file.size > 10 * 1024 * 1024) throw new Error("Each file must be 10 MB or smaller.");
        const binary = file.type.startsWith("image/") || /\.(pdf|xlsx)$/i.test(file.name);
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error("Could not read " + file.name));
          if (binary) reader.readAsDataURL(file); else reader.readAsText(file);
        });
        if (workflowFileLoad !== loading || inputScope !== scope) return;
        const response = await fetch("/api/files/process", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, type: file.type, ...(binary ? { dataUrl: data } : { textContent: data }) }),
        });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || "Could not process the file.");
        ready.push(result.file);
      }
      if (workflowFileLoad !== loading || inputScope !== scope) return;
      workflowFiles = ready;
      workflowFileStatus.textContent = ready.map(file => file.name).join(", ");
    } catch (error) {
      if (workflowFileLoad !== loading || inputScope !== scope) return;
      workflowFiles = [];
      workflowFileStatus.textContent = "";
      workflowError.textContent = error.message;
    } finally {
      if (workflowFileLoad === loading) {
        workflowFileLoad = null;
        workflowRun.disabled = false;
      }
    }
  });
  workflowForm.addEventListener("submit", event => {
    event.preventDefault();
    workflowError.textContent = "";
    try {
      if (sendBtn.disabled || workflowFileLoad) throw new Error("Wait for the current task or file upload to finish.");
      if (input.value.trim() || pendingAttachedFiles.length || editingMessageId) throw new Error("Send or clear the existing chat draft before starting a workflow.");
      const values = Object.fromEntries(new FormData(workflowForm));
      const request = SiaWorkflows.buildRequest(workflowSelect.value, values, workflowFiles);
      input.value = request.message;
      pendingWorkflow = {
        prompt: input.value,
        workflow: { ...request.workflow, action: request.action, sendNow: request.workflow.id === "customer_followup" },
      };
      pendingAttachedFiles = [...workflowFiles];
      renderFileChips();
      workflowDialog.close();
      composer.requestSubmit();
    } catch (error) { workflowError.textContent = error.message; }
  });
}

// ============================================================
// Global Keyboard Shortcuts (Ctrl+K, Ctrl+M, Escape, Ctrl+Enter)
// ============================================================
window.addEventListener("keydown", (e) => {
  // Ctrl+K / Cmd+K / /: Focus chat input
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (input) input.focus();
  }
  // Ctrl+M / Cmd+M: Toggle Sia Live Voice
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m") {
    e.preventDefault();
    if (isLiveModeActive) closeLiveMode();
    else openLiveMode();
  }
  // Escape: Close all open modals & stop speech
  else if (e.key === "Escape") {
    stopSpeaking(false);
    if (isLiveModeActive) closeLiveMode();
    if (knowledgeOverlay) knowledgeOverlay.hidden = true;
    if (modelsOverlay) modelsOverlay.hidden = true;
    if (deviceOverlay) deviceOverlay.hidden = true;
    if (briefingOverlay) briefingOverlay.hidden = true;
  }
});

// ============================================================
// Code Block Copy Button Delegation
// ============================================================
document.addEventListener("click", async (e) => {
  const downloadCodeBtn = e.target.closest(".download-code-btn");
  if (downloadCodeBtn) {
    const code = downloadCodeBtn.closest(".code-block-wrapper")?.querySelector("pre code")?.textContent;
    if (code !== undefined) {
      const extension = /^[a-z0-9]{1,12}$/i.test(downloadCodeBtn.dataset.extension || "") ? downloadCodeBtn.dataset.extension : "txt";
      startSiaDownload(`sia-generated.${extension}`, code, "text/plain;charset=utf-8");
    }
    return;
  }
  const downloadResponseBtn = e.target.closest(".download-response-btn");
  if (downloadResponseBtn) {
    const message = downloadResponseBtn.closest(".msg");
    if (message?.dataset.downloadText) startSiaDownload("sia-response.md", message.dataset.downloadText, "text/markdown;charset=utf-8");
    return;
  }
  const copyBtn = e.target.closest(".copy-code-btn");
  if (!copyBtn) return;
  const codeWrapper = copyBtn.closest(".code-block-wrapper");
  const codeEl = codeWrapper ? codeWrapper.querySelector("pre code") : null;
  if (!codeEl) return;

  try {
    await navigator.clipboard.writeText(codeEl.innerText);
    copyBtn.textContent = "Copied! ✅";
    copyBtn.classList.add("copied");
    setTimeout(() => {
      copyBtn.textContent = "Copy";
      copyBtn.classList.remove("copied");
    }, 2000);
  } catch (err) {
    console.warn("Clipboard write failed:", err);
  }
});

function startSiaDownload(fileName, contents, mimeType) {
  try {
    downloadTextFile(fileName, contents, mimeType);
  } catch (_) {
    addErrorMessage("SIA could not prepare that file download. Try again.");
  }
}

// ============================================================
// Ambient Sentinel Daily Briefing Modal Controls
// ============================================================
const sentinelBtn = document.getElementById("sentinel-btn");
const briefingOverlay = document.getElementById("briefing-overlay");
const briefingCloseBtn = document.getElementById("briefing-close-btn");
const briefingGreeting = document.getElementById("briefing-greeting");
const briefingText = document.getElementById("briefing-text");
const briefingStatsGrid = document.getElementById("briefing-stats-grid");

async function openSentinelBriefing() {
  if (!briefingOverlay) return;
  briefingOverlay.hidden = false;
  try {
    const res = await fetch("/api/sentinel/briefing");
    const data = await res.json();
    if (data.ok && data.briefing) {
      if (briefingGreeting) briefingGreeting.textContent = data.briefing.greeting || "Good day, sir.";
      if (briefingText) briefingText.textContent = data.briefing.briefing;
      if (briefingStatsGrid && data.briefing.telemetry) {
        const t = data.briefing.telemetry;
        const metric = (value) => {
          const number = Number(value);
          return Number.isFinite(number) ? String(number) : "—";
        };
        briefingStatsGrid.innerHTML = `
          <div style="background:rgba(255,255,255,0.05); padding:10px; border-radius:8px; border:1px solid rgba(255,255,255,0.08); text-align:center;">
            <div style="font-size:11px; color:var(--text-dim);">CPU LOAD</div>
            <div style="font-size:18px; font-weight:700; color:#38bdf8; margin-top:4px;">${metric(t.cpuLoad)}%</div>
          </div>
          <div style="background:rgba(255,255,255,0.05); padding:10px; border-radius:8px; border:1px solid rgba(255,255,255,0.08); text-align:center;">
            <div style="font-size:11px; color:var(--text-dim);">HOST RAM</div>
            <div style="font-size:18px; font-weight:700; color:#5ee0c8; margin-top:4px;">${metric(t.memUsagePct)}%</div>
          </div>
          <div style="background:rgba(255,255,255,0.05); padding:10px; border-radius:8px; border:1px solid rgba(255,255,255,0.08); text-align:center;">
            <div style="font-size:11px; color:var(--text-dim);">UPTIME</div>
            <div style="font-size:18px; font-weight:700; color:#c084fc; margin-top:4px;">${metric(t.uptimeHours)}h</div>
          </div>
        `;
      }
    }
  } catch (err) {
    if (briefingText) briefingText.textContent = "Failed to load telemetry briefing: " + err.message;
  }
}

if (sentinelBtn) sentinelBtn.addEventListener("click", openSentinelBriefing);
if (briefingCloseBtn && briefingOverlay) briefingCloseBtn.addEventListener("click", () => briefingOverlay.hidden = true);

// ============================================================
// Hiltron Real-Time Telemetry Polling (Health + Ambient Sentinel)
// ============================================================
function showMemorySyncStatus(status) {
  const notice = document.getElementById("memory-sync-warning");
  if (!notice) return;
  if (status === "degraded") notice.hidden = false;
  if (status === "connected" || status === "disabled") notice.hidden = true;
}

function showClientUpdate(serverVersion) {
  const notice = document.getElementById("client-update-notice");
  if (!notice || !serverVersion) return;
  const src = document.querySelector('script[src^="app.js?v="]')?.getAttribute("src");
  // Leave drafts, recording and any task already running in this tab alone.
  notice.hidden = !src || src === "app.js?v=" + serverVersion;
}

function getCpuSampleAgeMs(data, response, rttMs) {
  const measured = Date.parse(data.serverCpuMeasuredAt);
  const stamp = response.headers.get("X-SIA-Sampled-At");
  // The laptop clock can lag the server by more than a whole network trip.
  // Use two server timestamps and allow for the round trip as an upper bound.
  const now = stamp ? Number(stamp) : Date.now();
  if (!Number.isFinite(measured) || !Number.isFinite(now) || measured > now) return Infinity;
  return now - measured + rttMs;
}

let latestTelemetryRequest = 0;
async function updateHiltronTelemetry() {
  const currentRequest = ++latestTelemetryRequest;
  const hudServerStatus = document.getElementById("hud-server-status");
  const hudMemory = document.getElementById("hud-memory");
  const hudCpu = document.getElementById("hud-cpu");
  const hudLatency = document.getElementById("hud-latency");
  const hudBatteryItem = document.getElementById("hud-battery-item");
  const hudBattery = document.getElementById("hud-battery");
  const hudAlertItem = document.getElementById("hud-alert-item");
  const hudAlertText = document.getElementById("hud-alert-text");
  if (!hudMemory) return;

  try {
    const healthStartedAt = performance.now();
    const sentinel = fetch("/api/sentinel/status", { signal: AbortSignal.timeout(9000) })
      .then(response => response.ok ? response.json() : null).catch(() => null);
    const healthResult = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(9000) })
      .then(async (response) => ({
        response,
        data: response.ok ? await response.json() : null,
        rttMs: Math.round(performance.now() - healthStartedAt),
      })).catch(() => null);
    if (currentRequest !== latestTelemetryRequest) return;
    const healthRes = healthResult?.response;
    if (hudLatency) hudLatency.textContent = healthRes?.ok ? `${healthResult.rttMs}ms` : "Offline";

    if (healthRes && healthRes.ok) {
      const data = healthResult.data;
      showClientUpdate(healthRes.headers.get("X-SIA-Client-Version"));
      showMemorySyncStatus(data.memoryDatabase);
      if (hudServerStatus) hudServerStatus.textContent = data.status === "healthy" ? "ONLINE" : "DEGRADED";
      if (hudMemory) hudMemory.textContent = Number.isFinite(data.processMemoryMB) ? `${data.processMemoryMB.toFixed(1)} MB` : "Unavailable";
      if (hudCpu) {
        const sampleAgeMs = getCpuSampleAgeMs(data, healthRes, healthResult.rttMs);
        const freshSample = Number.isFinite(data.serverCpuPercent) && Number.isFinite(data.serverCpuSampleMs) && sampleAgeMs >= 0 && sampleAgeMs <= 30_000;
        hudCpu.textContent = freshSample ? `${data.serverCpuPercent.toFixed(1)}%` : "Measuring";
        hudCpu.title = freshSample
          ? `SIA Node process CPU over ${data.serverCpuSampleMs} ms, normalized across ${data.serverCpuProcessorCount} available logical processor(s). Sampled ${Math.round(sampleAgeMs / 1000)} seconds ago.`
          : "Waiting for a fresh measured SIA Node process CPU sample.";
      }
    } else {
      if (hudServerStatus) hudServerStatus.textContent = "OFFLINE";
      if (hudMemory) hudMemory.textContent = "Unavailable";
      if (hudCpu) hudCpu.textContent = "Unavailable";
    }

    const sentinelData = await sentinel;
    if (currentRequest !== latestTelemetryRequest) return;
    if (sentinelData) {
      const report = sentinelData.report;
      if (report) {
        if (hudBatteryItem && hudBattery) {
          if (report.batteryLevel !== null && report.batteryLevel !== undefined) {
            hudBattery.textContent = `${report.batteryLevel}%`;
            hudBatteryItem.hidden = false;
          } else {
            hudBatteryItem.hidden = true;
          }
        }
        if (hudAlertItem && hudAlertText) {
          if (report.alert) {
            hudAlertText.textContent = report.alert;
            hudAlertItem.hidden = false;
          } else {
            hudAlertItem.hidden = true;
          }
        }
      }
    }
  } catch (_) {
    if (currentRequest !== latestTelemetryRequest) return;
    if (hudServerStatus) hudServerStatus.textContent = "OFFLINE";
    hudMemory.textContent = "Unavailable";
    if (hudLatency) hudLatency.textContent = "Offline";
  }
}

setInterval(updateHiltronTelemetry, 10000);
setTimeout(updateHiltronTelemetry, 800);

