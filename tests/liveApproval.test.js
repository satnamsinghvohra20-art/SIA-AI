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
  vm.runInContext(src.slice(src.indexOf("const pendingChatPosts ="), src.indexOf("function stopWatchingChatWork(")), ctx);
  vm.runInContext(src.slice(src.indexOf("let liveApproval ="), src.indexOf("if (newChatBtn)")), ctx);
  vm.runInContext(src.slice(src.indexOf("const DEVICE_TASK_POLL_INTERVAL_MS ="), src.indexOf("\nif (deviceControlBtn)")), ctx);
  Object.assign(ctx, { setTimeout: fn => fn(), encodeURIComponent });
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
  await review.card.children[1].children[0].listeners.click();
  assert.equal(requests.length, 1);
  assert.equal(statuses.length, 0);
  assert.deepEqual(replies, ["Verified final result"]);
  assert.deepEqual(spoken, replies);
});

test("losing an approval response checks the original task without submitting again", async () => {
  const { ctx, review, replies, spoken } = start();
  const methods = [];
  const statuses = [
    { taskId: "task", status: "running" },
    { taskId: "task", status: "done", finalAnswer: "Verified the result." },
  ];
  ctx.fetch = async (url, options) => {
    methods.push(options.method || "GET");
    if (url === "/api/device/confirm") throw new Error("Connection dropped after submission");
    if (methods.length > 3) throw new Error("Extra request");
    assert.equal(url, "/api/device/task/task?review=1&conversationId=original");
    assert.equal(options.cache, "no-store");
    return { ok: true, status: 200, json: async () => statuses.shift() };
  };
  const approve = review.card.children[1].children[0];
  await Promise.all([approve.listeners.click(), approve.listeners.click()]);
  assert.deepEqual(methods, ["POST", "GET", "GET"]);
  assert.deepEqual(replies, ["Verified the result."]);
  assert.deepEqual(spoken, replies);
  assert.equal(review.dialog.open, false);
});

test("a decision already handled in another tab replaces the stale approval with its outcome", async () => {
  const { ctx, review, replies } = start();
  const methods = [];
  ctx.fetch = async (_url, options) => {
    methods.push(options.method || "GET");
    if (options.method === "POST") return { ok: false, status: 400, json: async () => ({ error: "Already handled" }) };
    return { ok: true, status: 200, json: async () => ({ taskId: "task", status: "error", finalAnswer: "Action was declined." }) };
  };
  await review.card.children[1].children[0].listeners.click();
  assert.deepEqual(methods, ["POST", "GET"]);
  assert.deepEqual(replies, ["Action was declined."]);
  assert.equal(review.dialog.open, false);
});

test("if the decision never arrived, keep the original prompt for an explicit choice", async () => {
  const { ctx, review, replies } = start();
  let submitted = 0;
  ctx.fetch = async (_url, options) => {
    if (options.method === "POST") { submitted++; throw new Error("Lost connection"); }
    return { ok: true, status: 200, json: async () => ({ taskId: "task", status: "awaiting_confirmation", pendingConfirmation: { confirmationId: "first" } }) };
  };
  const deny = review.card.children[1].children[1];
  await deny.listeners.click();
  assert.equal(submitted, 1);
  assert.equal(deny.disabled, false);
  assert.match(review.card.children[0].textContent, /Example[\s\S]*Hello[\s\S]*still waiting/i);
  assert.deepEqual(replies, []);
});

test("switching chats while a missing approval response is checked discards the stale result", async () => {
  const { ctx, review, replies, spoken } = start();
  let reads = 0;
  ctx.fetch = async (_url, options) => {
    if (options.method === "POST") throw new Error("Lost response");
    reads++;
    ctx.historyGeneration++;
    return { ok: true, status: 200, json: async () => ({ taskId: "task", status: "done", finalAnswer: "Old result" }) };
  };
  await review.card.children[1].children[0].listeners.click();
  assert.equal(reads, 1);
  assert.deepEqual(replies, []);
  assert.deepEqual(spoken, []);
});

test("a recovered next step requires a separate decision and cannot reuse a prior approval", async () => {
  const { ctx, review, replies, spoken } = start();
  const decisions = [];
  ctx.fetch = async (_url, options) => {
    if (options.method === "POST") {
      decisions.push(JSON.parse(options.body));
      if (decisions.length === 1) throw new Error("Interrupted response");
      return { ok: true, json: async () => ({ status: "error", finalAnswer: "Second step declined." }) };
    }
    return { ok: true, status: 200, json: async () => ({
      reviewedFrom: "task", taskId: "later", status: "awaiting_confirmation",
      pendingConfirmation: { action: "place_call", confirmationId: "another", params: { to: "Example" } },
    }) };
  };
  await review.card.children[1].children[0].listeners.click();
  assert.equal(decisions.length, 1);
  assert.match(review.card.children[0].textContent, /Place a call/);
  assert.deepEqual(spoken, []);
  await review.card.children[1].children[1].listeners.click();
  assert.deepEqual(decisions[1], { taskId: "later", conversationId: "original", confirmationId: "another", approved: false });
  assert.deepEqual(replies, ["Second step declined."]);
});

test("unavailable approval status stops checking without repeating or claiming the decision", async () => {
  const { ctx, review, replies } = start();
  const methods = [];
  ctx.fetch = async (_url, options) => {
    methods.push(options.method || "GET");
    if (methods.length > 4) return {ok:false, status:404};
    throw new Error("Connection lost");
  };
  await review.card.children[1].children[0].listeners.click();
  assert.deepEqual(methods, ["POST", "GET", "GET", "GET"]);
  assert.equal(review.dialog.open, false);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /check the device before retrying/i);
});

test("a missing approval status closes the stale prompt and warns without resubmitting", async () => {
  const { ctx, review, replies } = start();
  let sent = 0;
  ctx.fetch = async (_url, options) => {
    if (options.method === "POST") { sent++; throw new Error("Interrupted response"); }
    return { ok: false, status: 404 };
  };
  await review.card.children[1].children[0].listeners.click();
  assert.equal(sent, 1);
  assert.equal(review.dialog.open, false);
  assert.match(replies[0], /check the device before retrying/i);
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
  vm.runInContext(src.slice(src.indexOf("function reconcileChatTurns("), src.indexOf("function renderConversationList")), ctx);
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
