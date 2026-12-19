const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const src = require("node:fs").readFileSync(require.resolve("../client/app.js"), "utf8");

class Element {
  dataset = {};
  children = [];
  listeners = {};
  get firstElementChild() { return this.children[0]; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
  }
  remove() {
    const parent = this.parentElement;
    if (parent) parent.children = parent.children.filter(child => child !== this);
    this.parentElement = null;
  }
  addEventListener(event, fn) { this.listeners[event] = fn; }
  setAttribute() {}
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  querySelector() { return null; }
  querySelectorAll() { return this.children; }
}

function start() {
  const requests = [], replies = [], spoken = [], bubble = new Element();
  const ctx = vm.createContext({
    document: { createElement: () => new Element() }, liveVoiceOverlay: new Element(),
    liveStatusText: {}, setLiveMicStatus() {}, historyGeneration: 1, activeConversationId: "original",
    closeLiveMode: () => ctx.dismissLiveApproval(),
    addAssistantMessage: text => replies.push(text), refreshConversationList: async () => {},
    fetch: async (url, options) => {
      assert.equal(url, "/api/device/confirm");
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ctx.result };
    },
    result: { status: "done", finalAnswer: "Action declined." },
  });
  vm.runInContext(src.slice(src.indexOf("let liveApproval ="), src.indexOf("if (newChatBtn)")), ctx);
  vm.runInContext(src.slice(src.indexOf("function confirmationDescription"), src.indexOf("function showConfirmCard")), ctx);
  const review = ctx.showLiveApproval(bubble, text => spoken.push(text));
  ctx.renderChatApprovalCard(bubble, "task", {
    action: "send_whatsapp_message", confirmationId: "first", params: { to: "Example", message: "Hello" },
  }, review);
  return { ctx, review, bubble, requests, replies, spoken };
}

test("Live Voice shows the exact request and submits a decision only once", async () => {
  const { review, requests, replies, spoken } = start();
  assert.ok(review.dialog.open);
  assert.equal(review.dialog.firstElementChild.textContent, "Return to chat");
  assert.ok(review.dialog.firstElementChild.focused);
  assert.match(review.card.children[0].textContent, /Example[\s\S]*Hello/);
  assert.equal(requests.length, 0);
  const deny = review.card.children[1].children[1];
  await Promise.all([deny.listeners.click(), deny.listeners.click()]);
  assert.deepEqual(requests, [{ taskId: "task", confirmationId: "first", approved: false, conversationId: "original" }]);
  assert.equal(review.dialog.open, false);
  assert.deepEqual(replies, ["Action declined."]);
  assert.deepEqual(spoken, replies);
});

test("a follow-up approval moves back into chat when Live Voice closes without authorizing it", async () => {
  const { ctx, review, bubble, requests, spoken } = start();
  ctx.result = { status: "awaiting_confirmation", taskId: "next", pendingConfirmation: {
    confirmationId: "second", action: "place_call", params: { to: "Example" },
  } };
  await review.card.children[1].children[0].listeners.click();
  assert.equal(review.dialog.children.length, 2);
  assert.match(review.card.children[0].textContent, /Place a call/);
  review.dialog.firstElementChild.listeners.click();
  assert.equal(requests.length, 1);
  assert.equal(bubble.children[0], review.card);
  ctx.result = { status: "done", finalAnswer: "Declined" };
  await review.card.children[1].children[1].listeners.click();
  assert.equal(requests[1].taskId, "next");
  assert.equal(requests[1].approved, false);
  assert.deepEqual(spoken, []);
});

test("a stale approval cannot act in a different conversation", async () => {
  const { ctx, review, requests } = start();
  ctx.historyGeneration++;
  await review.card.children[1].children[0].listeners.click();
  assert.deepEqual(requests, []);
});

test("a restored background approval waits for the verified outcome before replying", async () => {
  const { ctx, review, requests, replies, spoken } = start();
  const decide = ctx.fetch;
  ctx.result = { taskId: "task", status: "running", finalAnswer: "Continuing…" };
  const statuses = [
    { taskId: "task", status: "running", finalAnswer: "Working…" },
    { taskId: "task", status: "done", finalAnswer: "Verified final result" },
  ];
  Object.assign(ctx, {
    setTimeout: fn => fn(), encodeURIComponent,
    fetch: async (url, options) => {
      if (url === "/api/device/confirm") return decide(url, options);
      assert.equal(url, "/api/device/task/task");
      assert.equal(options.cache, "no-store");
      assert.equal(replies.length, 0);
      return { ok: true, status: 200, json: async () => statuses.shift() };
    },
  });
  vm.runInContext(src.slice(src.indexOf("const DEVICE_TASK_POLL_INTERVAL_MS ="), src.indexOf("\nif (deviceControlBtn)")), ctx);
  await review.card.children[1].children[0].listeners.click();
  assert.equal(requests.length, 1);
  assert.equal(statuses.length, 0);
  assert.deepEqual(replies, ["Verified final result"]);
  assert.deepEqual(spoken, replies);
});

test("reload restores an actionable card once without submitting it", async () => {
  const { ctx, requests, bubble } = start();
  ctx.dismissLiveApproval();
  bubble.children[0].remove();
  const fetchDecision = ctx.fetch;
  Object.assign(ctx, {
    URLSearchParams, historyLoading: false, historyLoadToken: 0, emptyState: null,
    chatWindow: { querySelectorAll: () => [], lastElementChild: { querySelector: () => bubble } },
    scrollToBottom() {},
    fetch: async url => {
      assert.match(url, /conversationId=original/);
      return { ok: true, json: async () => ({ messages: [], pendingApprovals: [
        { taskId: "recovered", pendingConfirmation: { confirmationId: "saved", action: "place_call", params: { to: "Example" } } },
      ] }) };
    },
  });
  ctx.document.getElementById = () => null;
  ctx.document.querySelectorAll = () => bubble.children;
  vm.runInContext(src.slice(src.indexOf("function loadHistory("), src.indexOf("function renderConversationList")), ctx);
  for (let i = 0; i < 2; i++) {
    ctx.loadHistory();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(bubble.children.length, 1);
  assert.equal(requests.length, 0);
  ctx.fetch = fetchDecision;
  await bubble.children[0].children[1].children[1].listeners.click();
  assert.deepEqual(requests, [{ taskId: "recovered", confirmationId: "saved", approved: false, conversationId: "original" }]);
});
