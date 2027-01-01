const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { createAccountStore } = require("../server/accounts/store");
const { configureOwner } = require("../scripts/configureGoogleOwner");
const { configureInvite } = require("../scripts/configureGoogleInvite");
const WebSocket = require("ws");
const { randomUUID } = require("node:crypto");

const clientId = "123456789-fixture.apps.googleusercontent.com";
const owner = { email: "fixture@example.test", subject: "selected", access: "approved", lastLogin: 100 };

test("enrollment requires a unique verified Google record and cannot replace an existing owner", async () => {
  const directory = { accounts: [], clientId };
  const record = {};
  const store = { read: async () => directory, update: async (name, fn) => {
    assert.equal(name, "owner");
    return fn(record);
  } };
  await assert.rejects(configureOwner(store, owner.email));
  directory.accounts.push({ ...owner, access: "blocked" });
  await assert.rejects(configureOwner(store, owner.email));
  directory.accounts = [owner, { ...owner, subject: "another" }];
  await assert.rejects(configureOwner(store, owner.email));
  directory.accounts = [owner];
  await configureOwner(store, owner.email.toUpperCase());
  assert.deepEqual(record, { clientId, subject: owner.subject, sessions: [] });
  directory.accounts = [{ ...owner, subject: "another" }];
  await assert.rejects(configureOwner(store, owner.email));
  assert.equal(record.subject, "selected");
});

test("one invitation can be revoked without changing the owner or repurposing a guest history", async () => {
  const record = { clientId, subject: owner.subject, sessions: [{key:"existing"}] };
  const store = { update: async (name, fn) => { assert.equal(name, "owner"); return fn(record); } };
  const email = randomUUID().replaceAll("-", "") + "@gmail.com";
  await assert.rejects(configureInvite(store, "not an email"));
  await assert.rejects(configureInvite(store, "guest@example.test"));
  await assert.rejects(configureInvite(store, email, {promote:true}));
  await configureInvite(store, email.toUpperCase());
  assert.equal(record.invite.email, email);
  const key = record.invite.chatId;
  await configureInvite(store, email);
  assert.equal(record.invite.chatId, key);
  await assert.rejects(configureInvite(store, "b" + email));
  await assert.rejects(configureInvite(store, "b" + email, {revoke:true}));
  await assert.rejects(configureInvite(store, "b" + email, {promote:true}));
  record.invite.sessions.push({ key: "guest login" });
  await configureInvite(store, email, {promote:true});
  assert.equal(record.invite.role, "owner");
  assert.deepEqual(record.invite.sessions, []);
  assert.equal(record.invite.chatId, key);
  record.invite.sessions.push({ key: "co-owner login" });
  await configureInvite(store, email, {promote:true});
  assert.equal(record.invite.sessions.length, 1);
  await configureInvite(store, email, {revoke:true});
  assert.equal(record.invite, undefined);
  await configureInvite(store, email);
  assert.notEqual(record.invite.chatId, key);
  assert.deepEqual(record.sessions, [{key:"existing"}]);
  assert.equal(record.subject, owner.subject);
});

async function privateServer(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-private-workspace-"));
  const password = "isolated-test-only";
  const store = createAccountStore({ directory: path.join(dir, "accounts"), connectionString: "" });
  const server = spawn(process.execPath, ["--require", path.join(__dirname, "helpers/googleAccounts.cjs"), "server/index.js"], {
    cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production",
      SIA_PASSWORD: password, SESSION_SECRET: "fixture-private-only", SIA_DATA_DIR: dir,
      OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", RUNWAYML_API_SECRET: "",
      NEON_DATABASE_URL: "", DATABASE_URL: "", RAILWAY_VOLUME_MOUNT_PATH: dir },
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = new Promise(resolve => server.once("exit", resolve));
      server.kill();
      await exited;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  let port, output = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-20000); });
  for (let i = 0; !port && i < 450; i++) {
    assert.equal(server.exitCode, null, "server exited before startup");
    for (const line of output.split(/\r?\n/)) {
      try { const log = JSON.parse(line); if (log.action === "startup" && log.port) port = log.port; }
      catch { /* incomplete line */ }
    }
    if (!port) await delay(100);
  }
  assert.ok(port);
  const jar = new Map();
  const call = async (url, status, body, headers = {}) => {
    const res = await fetch("http://127.0.0.1:" + port + url, {
      method: body ? "POST" : "GET", redirect: "manual", body: body && JSON.stringify(body),
      headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1", cookie: [...jar.values()].join("; "), ...headers },
    });
    assert.equal(res.status, status, url);
    for (const cookie of res.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      jar.set(pair.split("=")[0], pair);
      if (/^sia_auth=(google|guest)-/.test(pair)) {
        assert.ok(cookie.includes("HttpOnly") && cookie.includes("Secure"));
        assert.equal(cookie.includes("Max-Age=2592000"), body.rememberDevice === true);
      }
    }
    return res.headers.get("content-type")?.includes("application/json") ? res.json() : res.text();
  };
  const login = async (sub, expected, variant = "", rememberDevice = false) => {
    const { nonce } = await call("/api/accounts/challenge", 200, {});
    const data = { nonce, credential: ["test-identity", nonce, sub, variant].join("|"), rememberDevice };
    await call("/api/accounts/google", expected, data);
    return data;
  };
  return {call, jar, login, password, port, store, dir};
}

test("the default Google workspace rejects every non-owner and obsolete entry point", { timeout:100000 }, async t => {
  const {call, jar, login, password, port, store} = await privateServer(t);
  const page = await call("/", 200);
  assert.match(page, /id="google-button"/);
  assert.doesNotMatch(page, /password|member-form|owner-mode|app-root|workspace\/|fixture@example/);
  for (const route of ["/member.html", "/accounts.html", "/login.html"]) await call(route, 302);
  await call("/api/accounts/challenge", 503, {});
  await call("/api/login", 403, { password });
  await call("/api/voice-command", 401, {}, { "X-Sia-Password": password });
  for (const route of ["admin", "support", "chats"]) await call("/api/accounts/" + route, 401);
  for (const route of ["register", "sign-in", "admin/setup"]) await call("/api/accounts/" + route, 401, { password });
  await store.update("directory", data => Object.assign(data, { accounts: [owner], clientId }));
  await configureOwner(store, owner.email);
  await login("fixture", 403, "", true);
  await login("another-verified-google-account", 403);
  assert.equal((await call("/api/accounts/current", 200)).role, "visitor");
  assert.match(await call("/", 200), /id="google-button"/);
  assert.doesNotMatch(await call("/", 200), /id="member"/);
  await call("/api/conversations", 401);
  await call("/api/accounts/chat", 401, { message: "Hello" });
  await call("/api/accounts/chats", 401);
  await call("/api/accounts/delete-chat", 401, { chatId: "private" });
  await login("selected", 401, "unverified");
  await login("selected", 401, "wrong-client");
  assert.equal((await store.read("owner")).sessions.length, 0);
  await call("/api/conversations", 401);
  const payload = await login("selected", 200, "", true);
  const previous = jar.get("sia_auth");
  assert.equal((await call("/api/accounts/current", 200)).role, "owner");
  assert.match(await call("/", 200), /id="app-root"/);
  await call("/api/conversations", 200);
  await t.test("the private workspace routes everyday message commands without a model or a second send", async t => {
    const first = "Message anuj Hi bro how you are doing?";
    const offline = await call("/api/chat/stream", 200, {message: first});
    assert.match(offline, /companion/i);
    assert.doesNotMatch(offline, /event: error|internal error|model catalog|AI provider/i);
    const pair = await call("/api/browser-companion/pair", 200, {});
    const wsUrl = new URL("/ws/browser", "ws://127.0.0.1:" + port);
    wsUrl.searchParams.set("sessionId", pair.sessionId);
    wsUrl.searchParams.set("pairToken", pair.pairToken);
    const companion = new WebSocket(wsUrl);
    t.after(() => companion.terminate());
    const lookups = [], sends = [];
    companion.on("message", raw => {
      const { id, type, params } = JSON.parse(raw);
      if (type === "ping") return;
      let result;
      if (type === "resolve_whatsapp_contact") {
        lookups.push(params.candidates);
        const name = params.candidates[0];
        result = { available:true, contact:name, ambiguous:name === "Alex", matches:[name] };
      } else if (type === "send_whatsapp") {
        sends.push(params);
        result = { sent:true, verified:params.to !== "Unconfirmed", reusedTab:true };
      } else assert.fail(type);
      companion.send(JSON.stringify({id, ok:true, result}));
    });
    await require("node:events").once(companion, "open");
    const {conversation} = await call("/api/conversations", 201, {});
    const submit = {message:first, conversationId:conversation.id, whatsAppSendId:randomUUID(), clientTurnId:randomUUID()};
    const answer = await call("/api/chat/stream", 200, submit);
    assert.match(answer, /Confirmed the WhatsApp message to anuj was sent/i);
    assert.doesNotMatch(answer, /event: error|internal error|approval required/i);
    assert.match(await call("/api/chat/stream", 200, submit), /DUPLICATE_SEND/);
    assert.equal(sends.length, 1);
    const saved = await call("/api/history?conversationId=" + conversation.id, 200);
    assert.deepEqual(saved.messages.map(m => m.role), ["user","assistant"]);
    assert.deepEqual(saved.messages.map(m => m.clientTurnId), [submit.clientTurnId, submit.clientTurnId]);
    assert.ok(saved.messages.every(m => m.id && m.id !== submit.clientTurnId));
    assert.ok(answer.includes(saved.messages[1].id));
    assert.equal(saved.messages[0].content, first);
    assert.match(saved.messages[1].content, /confirmed.*sent/i);
    const spoken = await call("/api/chat", 200, {message:"Message anuj hi bro how you're doing?"});
    assert.equal(spoken.routing.model, "direct-whatsapp");
    assert.ok(spoken.assistantMessageId && spoken.assistantMessageId !== spoken.userMessageId);
    const device = await call("/api/device/command", 200, {instruction:"Message Priya Kaur: I'll arrive at 6:30."});
    assert.equal(device.status, "done");
    const phone = await call("/api/chat", 200, {message:"Message +1 202 555 0149: 2 seats please."});
    assert.equal(phone.routing.model, "direct-whatsapp");
    assert.deepEqual(sends, [
      {to:"anuj",message:"Hi bro how you are doing?"},
      {to:"anuj",message:"hi bro how you're doing?"},
      {to:"Priya Kaur",message:"I'll arrive at 6:30."},
      {to:"+1 202 555 0149",number:"12025550149",message:"2 seats please."},
    ]);
    assert.deepEqual(lookups, [["anuj"],["anuj"],["anuj"],["Priya Kaur"]]);
    const uncertain = await call("/api/chat/stream", 200, {message:"Message Unconfirmed: call back"});
    assert.doesNotMatch(uncertain, /Confirmed the WhatsApp message|internal error/i);
    assert.match(uncertain, /check the chat|could not verify|did not confirm|not confirmed/i);
    assert.equal(sends.length, 5);
    const ambiguous = await call("/api/chat/stream", 200, {message:"Message Alex Hi there!"});
    assert.match(ambiguous, /multiple WhatsApp contacts/i);
    assert.equal(sends.length, 5);
  });
  await call("/api/accounts/admin", 401);
  await call("/api/accounts/logout", 200, {});
  await call("/api/conversations", 401, null, { cookie: previous });
  await call("/api/accounts/google", 403, payload);
  await login("selected", 200);
  await store.update("owner", data => { data.sessions[0].expiresAt = Date.now() - 1000; });
  await call("/api/conversations", 401);
  assert.match(await call("/", 200), /id="google-button"/);
});

test("two verified owners can use the same tools with independent sign-ins and revocation", {timeout:100000}, async t => {
  const {call, jar, login, store} = await privateServer(t);
  await store.update("directory", data => Object.assign(data, {accounts:[owner], clientId}));
  await configureOwner(store, owner.email);
  await store.update("owner", data => {
    data.invite = { email:"invited@example.test", subject:null, sessions:[], clientId, chatId:randomUUID(), role:"owner" };
  });
  const identity = () => [...jar.values()].join("; ");
  const expectOwner = async cookie => {
    const headers = {cookie};
    assert.equal((await call("/api/accounts/current", 200, null, headers)).role, "owner");
    assert.match(await call("/", 200, null, headers), /id="app-root"/);
    await call("/api/conversations", 200, null, headers);
    await call("/api/memory/knowledge", 200, null, headers);
    await call("/api/desktop-companion/status", 200, null, headers);
    await call("/api/browser-companion/status", 200, null, headers);
    await call("/api/accounts/chats", 401, null, headers);
  };
  await login("selected", 200);
  const first = identity();
  const desktopOne = await call("/api/desktop-companion/pair", 200, {});
  jar.clear();
  await login("unlisted", 403);
  await login("invited", 401, "unverified");
  await login("invited", 401, "wrong-client");
  assert.equal((await store.read("owner")).invite.subject, null);
  await login("invited", 200, "", true);
  const second = identity();
  assert.equal((await store.read("owner")).invite.subject, "invited");
  const desktopTwo = await call("/api/desktop-companion/pair", 200, {});
  assert.notEqual(desktopOne.sessionId, desktopTwo.sessionId);
  assert.equal(desktopOne.command.split(" ").at(-1), desktopTwo.command.split(" ").at(-1));
  await expectOwner(first);
  await expectOwner(second);
  await call("/api/accounts/logout", 200, {});
  await call("/api/conversations", 401, null, {cookie:second});
  await expectOwner(first);
  await login("different", 403, "changed-subject");
  await login("invited", 200);
  const current = identity();
  await call("/api/accounts/logout", 200, {}, {cookie:first});
  await expectOwner(current);
  await call("/api/conversations", 401, null, {cookie:first});
  await store.update("owner", data => { delete data.invite; });
  await call("/api/conversations", 401, null, {cookie:current});
  await login("invited", 403);
});

test("verified owners recover only their own memory on a new PC and keep separate browser connections", {timeout:100000}, async t => {
  const {call, jar, login, store} = await privateServer(t);
  await store.update("directory", data => Object.assign(data, {accounts:[owner], clientId}));
  await configureOwner(store, owner.email);
  await store.update("owner", data => {
    data.invite = { email:"invited@example.test", subject:null, sessions:[], clientId, chatId:randomUUID(), role:"owner" };
  });

  const loginOnNewBrowser = async subject => {
    jar.clear();
    await login(subject, 200);
    return (await call("/api/browser-companion/pair", 200, {})).sessionId;
  };
  const firstDevice = await loginOnNewBrowser("selected");
  const {conversation} = await call("/api/conversations", 201, {});
  const history = "/api/history?conversationId=" + conversation.id;
  const turn = {message:"What is 62 plus 19?", conversationId:conversation.id};
  await call("/api/chat", 200, turn);
  await call("/api/memory/knowledge", 200, {category:"fact",value:"Test preference for this owner"});
  const first = await call(history, 200);
  assert.equal(first.messages.length, 2);
  assert.equal(first.messages[0].content, turn.message);
  assert.match(first.messages[1].content, /81/);
  const saved = await call("/api/memory/export", 200);
  assert.match(JSON.stringify(saved.knowledge), /Test preference/);

  const secondDevice = await loginOnNewBrowser("selected");
  assert.notEqual(firstDevice, secondDevice);
  const restored = await call("/api/conversations", 200, null, {"X-SIA-Restore-Chat":conversation.id});
  assert.equal(restored.restored?.id, conversation.id);
  assert.deepEqual(restored.restored.page.messages, first.messages);
  assert.deepEqual((await call(history, 200)).messages, first.messages);
  assert.deepEqual((await call("/api/memory/export", 200)).knowledge, saved.knowledge);
  await call("/api/accounts/logout", 200, {});

  // A shared browser retains storage when a different person signs in.
  await login("invited", 200);
  assert.deepEqual((await call("/api/conversations", 200)).conversations, []);
  await call(history, 404);
  assert.doesNotMatch(JSON.stringify(await call("/api/memory/export", 200)), /Test preference/);
  await call("/api/voice-command", 200, {text:"What is 12 plus 32?",sessionId:saved.sessionId});
  const guestHistory = await call("/api/history", 200);
  assert.equal(guestHistory.messages.length, 2);
  assert.match(guestHistory.messages[1].content, /44/);
  const invitedDevice = await loginOnNewBrowser("invited");
  assert.notEqual(invitedDevice, secondDevice);
  assert.deepEqual((await call("/api/history", 200)).messages, guestHistory.messages);

  await loginOnNewBrowser("selected");
  const original = await call("/api/memory/export", 200);
  assert.deepEqual(original.conversations, saved.conversations);
  assert.deepEqual((await call("/api/history", 200)).messages, []);
  assert.deepEqual((await call(history, 200)).messages, first.messages);
});

test("shared chats revoke obsolete device reviews across browsers and owners stay independent", { timeout:100000 }, async t => {
  const {call, jar, login, store, port} = await privateServer(t);
  await store.update("directory", data => Object.assign(data, {accounts:[owner], clientId}));
  await configureOwner(store, owner.email);
  await store.update("owner", data => {
    data.invite = { email:"invited@example.test", subject:null, sessions:[], clientId, chatId:randomUUID(), role:"owner" };
  });
  await login("selected", 200);
  const pair = await call("/api/browser-companion/pair", 200, {});
  const wsUrl = new URL("/ws/browser", "ws://127.0.0.1:" + port);
  wsUrl.searchParams.set("sessionId", pair.sessionId);
  wsUrl.searchParams.set("pairToken", pair.pairToken);
  const companion = new WebSocket(wsUrl);
  t.after(() => companion.terminate());
  const actions = [];
  companion.on("message", raw => {
    const {id, type, params} = JSON.parse(raw);
    if (type === "ping") return;
    actions.push(type);
    const contact = params?.candidates?.[0];
    companion.send(JSON.stringify({id, ok:true, result:{available:true, contact, matches:[contact]}}));
  });
  await require("node:events").once(companion,"open");
  const first = new Map(jar);
  const switchTo = cookies => {
    jar.clear();
    for (const [key,value] of cookies) jar.set(key,value);
  };
  jar.clear();
  await login("selected", 200);
  const second = new Map(jar);
  const review = async conversationId => {
    const pending = await call("/api/device/command",200,{
      instruction:"Send WhatsApp message Alex: Synthetic review only.", reviewBeforeSend:true, conversationId,
    });
    assert.equal(pending.status, "awaiting_confirmation");
    return {url:"/api/device/task/"+pending.taskId, decline:{
      taskId:pending.taskId, confirmationId:pending.pendingConfirmation.confirmationId, approved:false, conversationId,
    }};
  };
  for (const change of ["edit","delete"]) await t.test(change + " from another browser", async () => {
    switchTo(first);
    const {conversation} = await call("/api/conversations",201,{});
    const history = "/api/history?conversationId="+conversation.id;
    const pending = await review(conversation.id);
    const original = await call(history,200);
    assert.equal(original.pendingApprovals.length,1);
    switchTo(second);
    assert.deepEqual((await call(history,200)).pendingApprovals,[]);
    const route = "/api/conversations/"+conversation.id;
    if (change === "edit") {
      await call(route+"/edit",200,{messageId:original.messages[0].id,content:"Check the time"});
    } else {
      const response = await fetch("http://127.0.0.1:"+port+route, {
        method:"DELETE", headers:{"Content-Type":"application/json",cookie:[...jar.values()].join("; ")},
        body:JSON.stringify({confirm:true}),
      });
      assert.equal(response.status,200);
    }
    switchTo(first);
    await call(pending.url,404);
    if (change === "edit") {
      assert.deepEqual((await call(history,200)).pendingApprovals,[]);
      await call("/api/device/confirm",400,pending.decline);
    }
  });
  switchTo(first);
  const privateReview = await review();
  await call(privateReview.url,200);
  await call("/api/accounts/logout",200,{});
  await login("invited",200);
  assert.equal((await call("/api/browser-companion/pair",200,{})).sessionId,pair.sessionId);
  await t.test("a different owner on the same browser cannot read a prior task", async () => {
    await call(privateReview.url,404);
  });
  await t.test("voice review cannot resume a prior owner's command", async () => {
    await call("/api/voice-command/confirm",400,privateReview.decline);
  });
  await call("/api/device/confirm",400,privateReview.decline);
  assert.ok(actions.every(action=>action==="resolve_whatsapp_contact"));
});

test("a reviewed legacy export can be restored under the verified owner on a new installation", { timeout:100000 }, async t => {
  const { toMemoryRecords } = require("../server/memoryImport");
  const { bindLegacyExport } = require("../server/accounts/memoryIdentity");
  const source = await privateServer(t);
  await source.store.update("directory", data => Object.assign(data, {accounts:[owner], clientId}));
  await configureOwner(source.store, owner.email);
  await source.login("selected", 200);
  const {conversation} = await source.call("/api/conversations", 201, {});
  await source.call("/api/chat", 200, {message:"What is 26 times 12?", conversationId:conversation.id});
  const backup = await source.call("/api/memory/export", 200);
  const legacy = { ...backup, sessionId:randomUUID() };

  const fresh = await privateServer(t);
  await fresh.store.update("directory", data => Object.assign(data, {accounts:[owner], clientId}));
  await configureOwner(fresh.store, owner.email);
  const config = await fresh.store.read("owner");
  assert.throws(() => bindLegacyExport(backup, config, "primary"), /browser export/);
  assert.throws(() => bindLegacyExport(legacy, config, "invited"), /second owner/);
  assert.throws(() => bindLegacyExport(legacy, {}, "primary"), /not configured/);
  const rebound = bindLegacyExport(legacy, config, "primary");
  assert.equal(rebound.sessionId, backup.sessionId);
  assert.notEqual(legacy.sessionId, rebound.sessionId);
  for (const {key,content} of toMemoryRecords(rebound)) {
    const name = path.join(fresh.dir, key);
    await fs.mkdir(path.dirname(name), {recursive:true});
    await fs.writeFile(name, content, {flag:"wx"});
  }
  await fresh.call("/api/history", 401);
  await fresh.login("selected", 200);
  const page = await fresh.call("/api/history?conversationId=" + conversation.id, 200);
  assert.deepEqual(page.messages.map(m=>m.content), backup.conversations[0].messages.map(m=>m.content));
  assert.match(page.messages[1].content, /312/);
  assert.deepEqual((await fresh.call("/api/memory/export", 200)).conversations, backup.conversations);
});

test("only the invited verified identity can reach its own saved chat and no owner tools", {timeout:100000}, async t => {
  const {call, jar, login, store} = await privateServer(t);
  await store.update("directory", data => Object.assign(data, { accounts: [owner], clientId }));
  await configureOwner(store, owner.email);
  await login("invited", 403);
  await store.update("owner", data => {
    data.invite = { email:"invited@example.test", subject:null, sessions:[], clientId, chatId:randomUUID() };
  });
  await login("invited", 401, "unverified");
  await login("invited", 401, "wrong-client");
  await login("unlisted", 403);
  assert.equal((await store.read("owner")).invite.subject, null);
  await login("invited", 200, "", true);
  const self = await call("/api/accounts/current", 200);
  assert.equal(self.role, "member");
  assert.equal(self.profile.email, "invited@example.test");
  const guest = jar.get("sia_auth");
  const headers = { "X-SIA-Member-Session":self.sessionId };
  assert.match(guest, /^sia_auth=guest-/);
  const home = await call("/", 200);
  assert.match(home, /id="member"/);
  assert.doesNotMatch(home, /id="app-root"|device-control-btn/);
  for (const path of ["conversations","history","memory/export","accounts/admin","desktop-companion/status","browser-companion/status"]) {
    await call("/api/" + path, 401, null, headers);
  }
  for (const path of ["chat","chat/stream","device/command","desktop-companion/pair","browser-companion/pair","voice-command","accounts/challenge"]) {
    await call("/api/" + path, path === "accounts/challenge" ? 409 : 401, {}, headers);
  }
  await call("/api/accounts/chat", 401, {message:"Hello"});
  const {chat} = await call("/api/accounts/chat", 200, {message:"My private question"}, headers);
  assert.match(chat.messages[1].content, /^Fixture reply/);
  const limit = await call("/api/accounts/chat", 503, {message:"Out of requests"}, headers);
  assert.match(limit.error, /daily free AI limit/i);
  const quick = await call("/api/accounts/chat", 200, {message:"What is 23 times 19?"}, headers);
  assert.equal(quick.chat.messages[1].content, "437");
  await call("/api/accounts/logout", 200, {}, headers);
  await call("/api/accounts/history", 401, {}, {...headers,cookie:guest});
  await login("another", 403, "changed-subject");
  await login("selected", 200);
  const ownerCookie = jar.get("sia_auth");
  await call("/api/accounts/history", 401, {chatId:chat.id}, headers);
  await call("/api/conversations", 200);
  jar.delete("sia_auth");
  await login("invited", 200);
  const session = await call("/api/accounts/current", 200);
  await call("/api/accounts/history", 401, {}, headers);
  headers["X-SIA-Member-Session"] = session.sessionId;
  assert.deepEqual((await call("/api/accounts/history", 200, {chatId:chat.id}, headers)).chat, chat);
  // An existing guest cookie must never inherit a newly granted role.
  await store.update("owner", data => { data.invite.role = "owner"; });
  await call("/api/conversations", 401);
  await call("/api/accounts/history", 401, {}, headers);
  assert.equal((await call("/api/accounts/current", 200)).role, "visitor");
  await login("invited", 200);
  assert.equal((await call("/api/accounts/current", 200)).role, "owner");
  await store.update("owner", data => { delete data.invite; });
  await call("/api/accounts/history", 401, {}, headers);
  assert.equal((await call("/api/accounts/current", 200)).role,"visitor");
  await call("/api/conversations", 200, null, {cookie:ownerCookie});
  await login("invited", 403);
});
