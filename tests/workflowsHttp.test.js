const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { buildRequest } = require("../client/workflows");
const root = path.join(__dirname, "..");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function events(text) {
  return text.split("\n\n").flatMap(block => {
    const match = block.match(/^event: (\w+)\ndata: (.+)$/s);
    return match ? [{ type: match[1], ...JSON.parse(match[2]) }] : [];
  });
}

test("five workflows pass authenticated HTTP, approval, source and history boundaries", { timeout: 60000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-workflows-"));
  const log = path.join(directory, "provider.jsonl");
  const child = spawn(process.execPath, ["--require", path.join(__dirname, "helpers/workflowProvider.cjs"), "server/index.js", "--local-accounts"], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, NODE_ENV: "production", PORT: "0", HOST: "127.0.0.1",
      SIA_PASSWORD: "workflow-test-only", SESSION_SECRET: "workflow-test-secret",
      OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", RUNWAYML_API_SECRET: "",
      NEON_DATABASE_URL: "", DATABASE_URL: "", SIA_DATA_DIR: directory,
      RAILWAY_VOLUME_MOUNT_PATH: directory, RAILWAY_SERVICE_ID: "workflow-test",
      SIA_FREE_ONLY: "true", SIA_MEDIA_PROVIDER: "runway", SIA_WORKFLOW_TEST_LOG: log,
    },
  });
  let output = "", socket;
  child.stdout.on("data", chunk => { output = (output + chunk).slice(-20000); });
  child.stderr.on("data", chunk => { output = (output + chunk).slice(-20000); });
  t.after(async () => {
    socket?.terminate();
    if (child.exitCode === null) { const ended = new Promise(resolve => child.once("exit", resolve)); child.kill(); await ended; }
    await fs.rm(directory, { recursive: true, force: true });
  });
  let base;
  for (let i = 0; i < 300 && !base; i++) {
    assert.equal(child.exitCode, null, output);
    const entry = output.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } })
      .find(item => item.event === "server.lifecycle" && item.action === "startup");
    if (entry?.port) base = "http://127.0.0.1:" + entry.port;
    else await sleep(100);
  }
  assert.ok(base, output);
  const login = await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "workflow-test-only" }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const request = (route, body, method = "POST") => fetch(base + route, {
    method, headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const create = async () => (await (await request("/api/conversations", {})).json()).conversation.id;
  const run = async (id, values, files = [], council = false) => {
    const conversationId = await create();
    const payload = buildRequest(id, values, files);
    const response = await request("/api/chat/" + (council ? "consensus" : "stream"), { ...payload, conversationId });
    assert.equal(response.status, 200, await response.clone().text());
    return { conversationId, data: council ? await response.json() : events(await response.text()) };
  };
  const history = async id => (await (await request("/api/history?conversationId=" + id, null, "GET")).json());
  const notes = await (await request("/api/files/process", { name: "meeting.txt", type: "text/plain", textContent: "SOURCE_MEETING: Meera will send the delivery estimate on Friday." })).json();
  const sales = await (await request("/api/files/process", { name: "sales.csv", type: "text/csv", textContent: "item,units,amount\nWidget,2,125\nGadget,1,75" })).json();
  assert.equal(notes.file.kind, "document");
  assert.equal(sales.file.kind, "tabular");
  for (const [id, values, files, marker] of [
    ["meeting_brief", { title: "Delivery review", notes: "SOURCE_MEETING: Alex will review the plan next Tuesday. Decide on a venue." }, [notes.file], /Meera will send the delivery estimate on Friday\./],
    ["document_review", { question: "Extract the delivery commitment." }, [notes.file], /SOURCE_MEETING/],
    ["spreadsheet_review", { question: "Total units times amount in INR." }, [sales.file], /INR 325/],
  ]) {
    for (const council of [false, true]) {
      const result = await run(id, values, files, council);
      const done = council ? result.data : result.data.find(event => event.type === "done");
      assert.equal(done.ok, true, JSON.stringify(result.data));
      assert.match(done.answer, marker);
      const restored = await history(result.conversationId);
      assert.equal(restored.messages.length, 2);
      assert.equal(restored.messages[1].content, done.answer);
      if (id === "meeting_brief") {
        assert.match(done.answer, /Alex will review the plan next Tuesday\./);
        assert.match(restored.messages[0].content, /Keep relative dates as written/);
        assert.match(restored.messages[0].content, /Decide on a venue\./);
      }
      assert.equal(done.userMessageId, restored.messages[0].id);
      assert.equal(done.assistantMessageId, restored.messages[1].id);
      assert.equal(done.userMessageAt, restored.messages[0].at);
      assert.equal(done.assistantMessageAt, restored.messages[1].at);
      assert.ok(Date.parse(done.userMessageAt) <= Date.parse(done.assistantMessageAt));
      assert.equal(restored.inProgress, false);
    }
  }
  await t.test("a timed-out synthesis preserves separate specialist replies and the original source in history", async () => {
    const result = await run("document_review", { question: "SIA_SYNTHESIS_TIMEOUT review the delivery details" }, [notes.file], true);
    assert.equal(result.data.ok, true);
    assert.equal(result.data.synthesisUnavailable, true);
    assert.equal(result.data.routing.model, null);
    assert.equal(result.data.perspectiveCount, 3);
    assert.match(result.data.answer, /separate replies/i);
    assert.match(result.data.answer, /SOURCE_MEETING/);
    assert.doesNotMatch(result.data.answer, /private timeout details/);
    const saved = await history(result.conversationId);
    assert.equal(saved.inProgress, false);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.messages[1].content, result.data.answer);
    assert.equal(saved.messages[1].id, result.data.assistantMessageId);
  });
  const malformed = await request("/api/chat/consensus", { message: "Read this", files: [{ kind: "document", name: "broken.txt" }] });
  assert.equal(malformed.status, 400);
  const fileOnly = await request("/api/chat/consensus", { files: [notes.file] });
  assert.equal(fileOnly.status, 200);
  assert.match((await fileOnly.json()).answer, /SOURCE_MEETING/);
  const failed = await request("/api/chat/consensus", { message: "SIA_FIXTURE_FAIL", files: [notes.file] });
  assert.equal(failed.status, 502);
  const truncated = await run("meeting_brief", { title: "SIA_FIXTURE_TRUNCATED", notes: "SOURCE_PARTIAL must never be saved as a finished answer." });
  assert.ok(!truncated.data.some(event => event.type === "done"));
  const interruption = truncated.data.find(event => event.type === "error");
  assert.match(interruption.error, /cut this reply short/);
  const interruptedHistory = await history(truncated.conversationId);
  assert.equal(interruptedHistory.messages.length, 2);
  assert.equal(interruptedHistory.messages[1].content, interruption.error);
  assert.doesNotMatch(interruptedHistory.messages[1].content, /SOURCE_PARTIAL/);
  assert.equal(interruptedHistory.inProgress, false);
  const recorded = (await fs.readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(recorded.filter(call => call.kind === "council").length >= 12);
  assert.ok(recorded.some(call => JSON.stringify(call.messages).includes("SOURCE_MEETING")));

  const disconnected = await run("customer_followup", { recipient: "Anuj", message: "Hi Anuj. SOURCE_FOLLOWUP" });
  assert.equal(disconnected.data.find(event => event.type === "done").ok, false);
  const pair = await (await request("/api/browser-companion/pair", {})).json();
  const url = new URL("/ws/browser", base.replace("http:", "ws:"));
  url.searchParams.set("sessionId", pair.sessionId); url.searchParams.set("pairToken", pair.pairToken);
  socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  const actions = [];
  let cartAdded = false, productOpened = false;
  socket.on("message", raw => {
    const command = JSON.parse(String(raw));
    if (!command.id) return;
    actions.push(command);
    let result;
    if (command.type === "send_whatsapp") result = { sent: true, verified: true, reusedTab: true };
    else if (command.type === "resolve_whatsapp_contact") result = { contact: "Anuj", matches: ["Anuj"], available: true, ambiguous: false };
    else {
      const action = command.params?.action || command.type;
      if (action === "add_to_cart") { cartAdded = true; result = { clicked: true }; }
      else if (action === "ui_read_screen") result = {
        url: productOpened ? "https://shop.example/nova" : "https://search.example/",
        cartReviewToken: "fixture-cart-page",
        visibleElements: cartAdded
          ? [{ name: "Shopping cart" }, { name: "Nova headphones quantity 1 INR 2,499" }]
          : productOpened
            ? [{ name: "Nova headphones INR 2,499 free delivery" }, { name: "Add to Cart", role: "Button", enabled: true, x: 30, y: 50 }]
            : [{ name: "Shop Example: Nova headphones INR 2,499 free delivery" }, { name: "Retail Example: Nova headphones INR 2,999 free delivery" }],
      };
      else {
        if (command.type === "SIA_OPEN_URL") productOpened = command.params?.url === "https://shop.example/nova";
        result = { opened: true, openedUrl: command.params?.url || "https://search.example/", reusedTab: true };
      }
    }
    socket.send(JSON.stringify({ id: command.id, ok: true, result }));
  });
  const followup = await run("customer_followup", { recipient: "Anuj", message: 'Hi Anuj, please ask "Meera".\nThanks!' });
  const pending = followup.data.find(event => event.type === "steps");
  assert.deepEqual(pending.pendingConfirmation.params, { to: "Anuj", message: 'Hi Anuj, please ask "Meera".\nThanks!' });
  assert.equal(actions.filter(command => command.type === "send_whatsapp").length, 0);
  const approve = async (task, conversationId, approved = true) => {
    const response = await request("/api/device/confirm", { taskId: task.taskId, confirmationId: task.pendingConfirmation.confirmationId, conversationId, approved });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await approve(pending, followup.conversationId)).data.status, "done");
  assert.equal(actions.filter(command => command.type === "send_whatsapp").length, 1);
  await approve(pending, followup.conversationId);
  assert.equal(actions.filter(command => command.type === "send_whatsapp").length, 1, "repeated approval must not repeat the send");
  assert.match((await history(followup.conversationId)).messages.at(-1).content, /Confirmed.*Anuj.*sent/i);
  const localPhone = await run("customer_followup", { recipient: "98765 43210", message: "Reference 1234" });
  const phone = localPhone.data.find(event => event.type === "steps");
  assert.equal(phone.pendingConfirmation.params.to, "+919876543210");
  assert.equal(phone.pendingConfirmation.params.message, "Reference 1234");
  assert.equal(actions.filter(command => command.type === "send_whatsapp").length, 1, "wait for approval");
  assert.equal((await approve(phone, localPhone.conversationId)).data.status, "done");
  const sentByNumber = actions.filter(command => command.type === "send_whatsapp");
  assert.equal(sentByNumber.length, 2);
  assert.equal(sentByNumber[1].params.number, "919876543210");
  assert.equal(sentByNumber[1].params.message, "Reference 1234");
  const directChat = await create();
  const directRequest = buildRequest("customer_followup", { recipient: "98765 43210", message: "Reference 4567" });
  const direct = { ...directRequest, workflow: { ...directRequest.workflow, sendNow: true },
    conversationId: directChat, whatsAppSendId: require("node:crypto").randomUUID() };
  const stream = async payload => events(await (await request("/api/chat/stream", payload)).text());
  const mismatched = await request("/api/chat/stream", { ...direct, message: direct.message + " changed" });
  assert.equal(mismatched.status, 400);
  const sent = await stream(direct);
  assert.equal(sent.find(e => e.type === "steps").pendingConfirmation, null);
  assert.match(sent.find(e => e.type === "done").answer, /Confirmed.*sent/);
  assert.equal((await history(directChat)).pendingApprovals.length, 0);
  assert.equal((await history(directChat)).messages.length, 2);
  assert.ok((await stream(direct)).some(e => e.code === "DUPLICATE_SEND"));
  assert.equal(actions.filter(c => c.type === "send_whatsapp").length, 3);
  const manual = await stream({ message: "Send WhatsApp message to Anuj: Test 123", conversationId: await create(),
    whatsAppSendId: require("node:crypto").randomUUID() });
  assert.match(manual.find(e => e.type === "done").answer, /Confirmed.*sent/);
  const lastSend = actions.filter(c => c.type === "send_whatsapp").at(-1);
  assert.deepEqual(lastSend.params, { to: "Anuj", message: "Test 123" });
  const shopping = await run("shopping_compare", { product: "Nova headphones", market: "India INR Delhi", stores: "Shop Example, Retail Example" });
  const cartPending = shopping.data.find(event => event.type === "steps");
  assert.equal(cartPending?.pendingConfirmation?.action, "add_to_cart", JSON.stringify(shopping.data));
  assert.equal(cartAdded, false);
  assert.match(cartPending.pendingConfirmation.comparison, /INR 2,499 at Shop Example including free delivery/);
  const saved = (await history(shopping.conversationId)).pendingApprovals;
  assert.equal(saved[0].pendingConfirmation.comparison, cartPending.pendingConfirmation.comparison);
  const cartResult = await approve(cartPending, shopping.conversationId);
  assert.equal(cartResult.data.status, "done", JSON.stringify(cartResult.data));
  assert.equal(cartAdded, true);
  assert.equal(actions.filter(command => command.params?.action === "add_to_cart").length, 1);
  assert.equal(actions.some(command => command.params?.action === "submit_order"), false);
  assert.match((await history(shopping.conversationId)).messages.at(-1).content, /cart/i);

  await t.test("instant chat and voice answers preserve history without sending any browser command", async () => {
    const headers = { Cookie: cookie, "X-Sia-Password": "workflow-test-only", "Content-Type": "application/json" };
    async function send(path, input) {
      const response = await fetch(base + "/api/" + path, { method: "POST", headers, body: JSON.stringify(input) });
      assert.equal(response.status, 200);
      if (path !== "chat/stream") return response.json();
      const events = await response.text();
      assert.match(events, /event: token/);
      return JSON.parse(events.split("event: done\ndata: ")[1].split("\n")[0]);
    }
    const conversationId = await create();
    const before = actions.length;
    const first = await send("chat/stream", { conversationId, message: "Calculate 11 plus 2 then calculate 217 minus 83" });
    assert.match(first.answer, /2\. 134/);
    const question = "What was the result of the subtraction in my previous request? Answer with just the number.";
    const recalled = await send("chat", { conversationId, message: question });
    assert.equal(recalled.answer, "134");
    assert.equal(recalled.routing.classifiedBy, "instant_answer");
    assert.ok(recalled.userMessageId && recalled.assistantMessageId);
    const second = await send("chat", { conversationId, message: "What is 82 minus 19?" });
    assert.equal(second.answer, "63");
    const again = await send("chat/stream", { conversationId, message: question });
    assert.equal(again.answer, "63");
    assert.equal(again.model, "sia-direct");
    const recent = await (await fetch(base + "/api/history?conversationId=" + conversationId, { headers })).json();
    assert.equal(recent.messages.length, 8);
    assert.equal(recent.messages.at(-1).content, "63");
    const voice = await send("voice-command", { text: "Sia, what is 23 times 19?" });
    assert.equal(voice.reply, "437");
    const percent = await send("chat/stream", { conversationId, message: "What is 17.5 percent of 240?" });
    assert.equal(percent.model, "sia-direct");
    assert.equal(percent.answer, "42");
    const previous = await send("chat", { conversationId, message: "Repeat the previous result" });
    assert.equal(previous.answer, "42");
    assert.equal(previous.routing.classifiedBy, "instant_answer");
    const decimal = await send("voice-command", { text: "Sia, what is 0.1 plus 0.2?" });
    assert.equal(decimal.reply, "0.3");
    assert.equal(actions.length, before);
    const selected = { "X-SIA-Restore-Chat": conversationId };
    const unauthorized = await fetch(base + "/api/conversations", { headers: selected });
    assert.equal(unauthorized.status, 401);
    const restore = async id => (await fetch(base + "/api/conversations", {
      headers: { Cookie: cookie, "X-SIA-Restore-Chat": id },
    })).json();
    const bundled = await restore(conversationId);
    assert.equal(bundled.restored.id, conversationId);
    assert.deepEqual(bundled.restored.page, await history(conversationId));
    const stale = await restore("deleted-or-unknown");
    assert.equal(stale.restored.id, stale.conversations[0].id);
    assert.deepEqual(stale.restored.page, await history(stale.restored.id));
    const listOnly = await (await request("/api/conversations", null, "GET")).json();
    assert.equal(listOnly.restored, undefined);
  });
});
