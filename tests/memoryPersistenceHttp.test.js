const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const serverPath = path.join(__dirname, "..", "server", "index.js");

async function stopServer(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 4000))]);
  if (child.exitCode === null) {
    const forcedExit = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await Promise.race([forcedExit, new Promise((resolve) => setTimeout(resolve, 1000))]);
  }
}

async function startServer(t, dataDir, environment = {}, args = []) {
  const child = spawn(process.execPath, [...args, serverPath, "--local-accounts"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      OPENROUTER_API_KEY: "",
      NEON_DATABASE_URL: "",
      DATABASE_URL: "",
      SIA_PASSWORD: "memory-restart-test-password",
      SESSION_SECRET: "memory-restart-test-secret",
      SIA_DATA_DIR: dataDir,
      RAILWAY_VOLUME_MOUNT_PATH: dataDir,
      RAILWAY_SERVICE_ID: "memory-restart-test",
      HOST: "127.0.0.1",
      PORT: "0",
      ...environment,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let startupOutput = "";
  child.stdout.on("data", (chunk) => { startupOutput = `${startupOutput}${chunk}`.slice(-4000); });
  child.stderr.on("data", (chunk) => { startupOutput = `${startupOutput}${chunk}`.slice(-4000); });
  t.after(async () => {
    await stopServer(child);
  });

  // Node's default test runner starts files concurrently. On slower Windows
  // hosts, unrelated test workers can delay server startup beyond six seconds.
  // Allow 30 seconds so load does not turn a healthy server into a false test
  // failure while still placing a firm bound on a real startup regression.
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) assert.fail(`SIA exited during startup (${child.exitCode}): ${startupOutput}`);
    const startupEvent = startupOutput.split(/\r?\n/).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).find((event) => event?.event === "server.lifecycle" && event.action === "startup");
    if (startupEvent?.port) {
      const base = `http://127.0.0.1:${startupEvent.port}`;
      try {
        if ((await fetch(`${base}/api/health`)).ok) return { child, base, getOutput: () => startupOutput };
      } catch (_) { /* The socket may not be accepting yet; retry the health probe. */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`SIA test server did not become available: ${startupOutput}`);
}

function cookieFrom(login) {
  const values = typeof login.headers.getSetCookie === "function"
    ? login.headers.getSetCookie()
    : [login.headers.get("set-cookie")];
  return values.map((value) => value.split(";")[0]).filter(Boolean).join("; ");
}

test("a failed transcript sync preserves the reply, warns the client and recovers without resending", async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-recover-turn-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const { base } = await startServer(t, dataDir, {
    NEON_DATABASE_URL: "postgres://test.invalid/isolated-memory",
  }, ["--require", path.join(__dirname, "helpers", "offlineMemory.cjs")]);
  const login = await fetch(base + "/api/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "memory-restart-test-password" }),
  });
  assert.equal(login.status, 200);
  const headers = { Cookie: cookieFrom(login), "Content-Type": "application/json" };
  const post = (route, payload) => fetch(base + "/api/" + route, {
    method: "POST", headers, body: JSON.stringify(payload),
  });
  const { conversation } = await (await post("conversations", {})).json();
  const message = "open my calendar";
  const marker = path.join(dataDir, "pause-sync");
  await fs.writeFile(marker, "");
  const streamed = await (await post("chat/stream", { message, conversationId: conversation.id })).text();
  assert.match(streamed, /event: done[\s\S]*Google Calendar[\s\S]*event: memory_pending/);
  assert.equal((streamed.match(/event: done/g) || []).length, 1);
  const health = async () => (await (await fetch(base + "/api/health")).json()).memoryDatabase;
  assert.equal(await health(), "degraded");
  const separate = await post("conversations", {});
  assert.equal(separate.status, 201, "another chat must stay available");
  const id = (await separate.json()).conversation.id;
  const regular = await post("chat", { message, conversationId: id });
  assert.equal(regular.status, 200);
  assert.equal(regular.headers.get("x-sia-memory"), "pending");
  assert.match((await regular.json()).answer, /Google Calendar/);
  await fs.unlink(marker);
  const deadline = Date.now() + 12000;
  while (await health() !== "connected" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await health(), "connected");
  const synced = await fs.readFile(path.join(dataDir, "synced-transcripts"), "utf8");
  const uploads = synced.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(uploads.length, 2, "one recovered transcript per chat");
  for (const chat of [conversation.id, id]) {
    const history = await (await fetch(base + "/api/history?conversationId=" + chat, { headers })).json();
    assert.deepEqual(history.messages.map(m => m.role), ["user", "assistant"]);
    const row = uploads.find(([key]) => key.endsWith("_" + chat.replace(/-/g, "") + "/chat-history.jsonl"));
    assert.ok(row, "the recovered records include this chat");
    const remote = row[1].trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(remote.map(m => [m.id, m.content]), history.messages.map(m => [m.id, m.content]));
  }

  await t.test("a failed device reply upload retries the file without appending a second reply", async () => {
    const { conversation: chat } = await (await post("conversations", {})).json();
    const pause = path.join(dataDir, "pause-reply-sync");
    await fs.writeFile(pause, "");
    const response = await post("device/command", {
      instruction: message, conversationId: chat.id, background: true, waitForResult: true,
    });
    const result = await response.json();
    assert.equal(result.status, "done");
    assert.match(result.finalAnswer, /Google Calendar/);
    assert.equal(response.headers.get("x-sia-memory"), "pending");
    const original = await (await fetch(base + "/api/history?conversationId=" + chat.id, { headers })).json();
    assert.deepEqual(original.messages.map(m => m.id), [result.userMessageId, result.assistantMessageId]);
    await fs.unlink(pause);
    const deadline = Date.now() + 12000;
    while (await health() !== "connected" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await health(), "connected");
    const synced = await fs.readFile(path.join(dataDir, "synced-transcripts"), "utf8");
    const rows = synced.trim().split("\n").map(line => JSON.parse(line))
      .filter(([key]) => key.endsWith("_" + chat.id.replace(/-/g, "") + "/chat-history.jsonl"));
    assert.equal(rows.length, 2, "one initial prompt and one restored transcript");
    const restored = rows[1][1].trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(restored.map(m => [m.id, m.content]), original.messages.map(m => [m.id, m.content]));
  });
});

test("temporary Neon outage leaves login available and retries memory restoration", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-memory-outage-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const server = await startServer(t, dataDir, {
    NEON_DATABASE_URL: "postgresql://test:test@127.0.0.1:1/sia?sslmode=require",
  });
  const request = async (pathname, options) => {
    try { return await fetch(`${server.base}${pathname}`, options); }
    catch (error) { throw new Error(`Request ${pathname} failed. Server output: ${server.getOutput()}`, { cause: error }); }
  };

  const authStatus = await request("/api/auth-status");
  assert.equal(authStatus.status, 200, "login discovery should work while memory storage is unavailable");
  assert.deepEqual(await authStatus.json(), { authRequired: true });

  const login = await request("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "memory-restart-test-password" }),
  });
  assert.equal(login.status, 200, "auth should not be coupled to the database restore");
  const cookie = cookieFrom(login);
  assert.ok(cookie);

  const failedLogins = [];
  for (let attempt = 0; attempt < 11; attempt += 1) {
    failedLogins.push(await request("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
      body: JSON.stringify({ password: "incorrect-test-password" }),
    }));
  }
  assert.equal(failedLogins.slice(0, 10).every((response) => response.status === 401), true);
  assert.equal(failedLogins[10].status, 429, "the local fallback must continue limiting login attempts during a Neon outage");

  const unavailableHistory = await request("/api/history", { headers: { Cookie: cookie } });
  assert.equal(unavailableHistory.status, 503, "memory-backed APIs should fail clearly until restore succeeds");
  assert.match((await unavailableHistory.json()).error, /memory storage is temporarily unavailable/i);

  await new Promise((resolve) => setTimeout(resolve, 1_050));
  const retriedHistory = await request("/api/history", { headers: { Cookie: cookie } });
  assert.equal(retriedHistory.status, 503, "a later request should retry initialization without crashing the process");
  assert.match((await retriedHistory.json()).error, /memory storage is temporarily unavailable/i);

  const authStatusAfterFailure = await request("/api/auth-status");
  assert.equal(authStatusAfterFailure.status, 200, "a failed database attempt must not poison auth endpoints");
});

test("chat history and knowledge memory survive a server restart on persistent storage", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-memory-restart-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  let server = await startServer(t, dataDir);
  const login = await fetch(`${server.base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "memory-restart-test-password" }),
  });
  assert.equal(login.status, 200);
  const cookie = cookieFrom(login);

  const created = await fetch(`${server.base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  const { conversation } = await created.json();
  assert.equal(created.status, 201);

  const chat = await fetch(`${server.base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "take screenshot", conversationId: conversation.id }),
  });
  assert.equal(chat.status, 200);
  const chatResult = await chat.json();
  assert.match(chatResult.answer, /hosted server/);

  const memory = await fetch(`${server.base}/api/memory/knowledge`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ category: "project", key: "Orchid archive", value: "Keep this memory after refresh." }),
  });
  assert.equal(memory.status, 200);

  const forgottenContext = await fetch(`${server.base}/api/memory/context?conversationId=${encodeURIComponent(conversation.id)}`, {
    method: "DELETE",
    headers: { Cookie: cookie },
  });
  assert.equal(forgottenContext.status, 200);
  assert.equal((await forgottenContext.json()).ok, true);
  const historyAfterForget = await fetch(`${server.base}/api/history?conversationId=${encodeURIComponent(conversation.id)}`, {
    headers: { Cookie: cookie },
  });
  const historyAfterForgetBody = await historyAfterForget.json();
  assert.equal(historyAfterForgetBody.messages.length, 2, "forgetting context keeps the transcript available");
  assert.equal(historyAfterForgetBody.summary, "");

  const unauthenticatedForget = await fetch(`${server.base}/api/memory/context?conversationId=${encodeURIComponent(conversation.id)}`, { method: "DELETE" });
  assert.equal(unauthenticatedForget.status, 401);

  const exportUrl = server.base + "/api/memory/export";
  const denied = await fetch(exportUrl);
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("cache-control") || "", /no-store/);
  const backupResponse = await fetch(exportUrl, { headers: { Cookie: cookie } });
  assert.equal(backupResponse.status, 200);
  assert.match(backupResponse.headers.get("content-disposition"), /attachment; filename="sia-memory-backup-/);
  assert.match(backupResponse.headers.get("cache-control"), /no-store/);
  const backup = await backupResponse.json();
  assert.equal(backup.schemaVersion, 1);
  assert.equal(backup.knowledge.projects["Orchid archive"], "Keep this memory after refresh.");
  assert.equal(backup.conversations.length, 1);
  assert.deepEqual(backup.conversations[0].messages.map((message) => message.role), ["user", "assistant"]);

  const originalSessionId = cookie.match(/(?:^|;\s*)sia_session=([^;]+)/)?.[1];
  assert.ok(originalSessionId);
  // Even after a successful cached read, a damaged file must stop an export.
  const folderForBackup = path.join(dataDir, "sessions", originalSessionId + "_" + conversation.id.replace(/-/g, ""));
  for (const name of ["chat-history.jsonl", "brain-state.json"]) {
    const file = path.join(folderForBackup, name);
    const saved = await fs.readFile(file, "utf8");
    try {
      const damaged = saved + "\nprivate-incomplete-line";
      await fs.writeFile(file, damaged);
      const result = await fetch(exportUrl, { headers: { Cookie: cookie } });
      assert.equal(result.status, 500);
      assert.equal(result.headers.get("content-disposition"), null);
      assert.doesNotMatch(await result.text(), /private-incomplete-line|Orchid archive/);
      assert.doesNotMatch(server.getOutput(), /private-incomplete-line/);
      assert.equal(await fs.readFile(file, "utf8"), damaged);
    } finally { await fs.writeFile(file, saved); }
  }
  const again = await fetch(exportUrl, { headers: { Cookie: cookie } });
  assert.equal(again.status, 200);
  assert.deepEqual((await again.json()).conversations, backup.conversations);
  await stopServer(server.child);
  server = await startServer(t, dataDir);

  const history = await fetch(`${server.base}/api/history?conversationId=${encodeURIComponent(conversation.id)}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(history.status, 200);
  const restored = await history.json();
  assert.deepEqual(restored.messages.map((message) => message.role), ["user", "assistant"]);
  assert.equal(restored.messages[0].content, "take screenshot");
  assert.match(restored.messages[1].content, /hosted server/);

  const knowledge = await fetch(`${server.base}/api/memory/knowledge`, { headers: { Cookie: cookie } });
  assert.equal(knowledge.status, 200);
  const knowledgeResult = await knowledge.json();
  const scoped = "?conversationId=" + encodeURIComponent(conversation.id);
  const preferences = await fetch(server.base + "/api/memory/knowledge" + scoped, { headers: { Cookie: cookie } });
  assert.match(preferences.headers.get("cache-control"), /no-store/);
  const restoredBrain = await (await fetch(server.base + "/api/brain" + scoped, { headers: { Cookie: cookie } })).json();
  assert.deepEqual((await preferences.json()).taskPlaybook, restoredBrain.task_playbook);
  assert.deepEqual(restoredBrain.task_playbook, backup.conversations[0].state.task_playbook);
  assert.ok(restoredBrain.task_playbook.never_do.length);
  const unknownChat = "?conversationId=00000000-0000-0000-0000-000000000000";
  for (const endpoint of ["/api/memory/knowledge", "/api/brain"]) {
    assert.equal((await fetch(server.base + endpoint + unknownChat, { headers: { Cookie: cookie } })).status, 404);
    assert.equal((await fetch(server.base + endpoint + scoped)).status, 401);
  }
  assert.equal(knowledgeResult.knowledge.projects["Orchid archive"], "Keep this memory after refresh.");
  assert.equal(cookie.match(/(?:^|;\s*)sia_session=([^;]+)/)?.[1], originalSessionId);
});

test("editing a recent user message replaces it and removes its stale replies from persisted history", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-message-edit-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const server = await startServer(t, dataDir);
  const login = await fetch(`${server.base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "memory-restart-test-password" }),
  });
  const cookie = cookieFrom(login);
  const created = await fetch(`${server.base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  const { conversation } = await created.json();

  for (const message of ["take screenshot", "take screenshot again"]) {
    const response = await fetch(`${server.base}/api/chat`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ message, conversationId: conversation.id }),
    });
    assert.equal(response.status, 200);
  }

  const before = await fetch(`${server.base}/api/history?conversationId=${encodeURIComponent(conversation.id)}`, { headers: { Cookie: cookie } });
  const beforeBody = await before.json();
  assert.deepEqual(beforeBody.messages.map((message) => message.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(beforeBody.messages[0].editable, true);
  const messageId = beforeBody.messages[0].id;
  const edited = await fetch(`${server.base}/api/conversations/${encodeURIComponent(conversation.id)}/edit`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ messageId, content: "open calculator" }),
  });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).ok, true);

  const after = await fetch(`${server.base}/api/history?conversationId=${encodeURIComponent(conversation.id)}`, { headers: { Cookie: cookie } });
  const afterBody = await after.json();
  assert.deepEqual(afterBody.messages.map((message) => message.role), ["user"]);
  assert.equal(afterBody.messages[0].id, messageId);
  assert.equal(afterBody.messages[0].content, "open calculator");
  const index = await fetch(server.base + "/api/conversations", { headers: { Cookie: cookie } });
  const listing = (await index.json()).conversations.find(item => item.id === conversation.id);
  assert.equal(listing.title, "open calculator", "editing the first prompt also updates Previous chats");

  const staleSearch = await fetch(`${server.base}/api/conversations/search?q=screenshot`, { headers: { Cookie: cookie } });
  assert.equal(staleSearch.status, 200);
  assert.deepEqual((await staleSearch.json()).results, [], "deleted replies should not remain in transcript search");

  const resend = () => fetch(server.base + "/api/chat/stream", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "open calculator", conversationId: conversation.id, editedMessageId: messageId }),
  });
  const stream = await resend();
  assert.equal(stream.status, 200);
  assert.match(await stream.text(), /event: done/);
  const restored = await fetch(server.base + "/api/history?conversationId=" + conversation.id, { headers: { Cookie: cookie } });
  const records = (await restored.json()).messages;
  assert.deepEqual(records.map((item) => item.role), ["user", "assistant"], "edit and resend stores the edited question once");
  assert.equal(records[0].id, messageId);
  assert.equal((await resend()).status, 409, "a stale edit cannot execute the same action a second time");
  const deletion = (confirm, credentials = cookie) => fetch(server.base + "/api/conversations/" + conversation.id, {
    method: "DELETE",
    headers: { Cookie: credentials, "Content-Type": "application/json" },
    body: JSON.stringify({ confirm }),
  });
  assert.equal((await deletion(false)).status, 400);
  assert.equal((await deletion(true, "")).status, 401);
  const sibling = await fetch(server.base + "/api/conversations", {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}",
  });
  const keep = (await sibling.json()).conversation;
  assert.equal((await deletion(true)).status, 200);
  assert.equal((await deletion(true)).status, 404);
  const historyAfter = await fetch(server.base + "/api/history?conversationId=" + conversation.id, { headers: { Cookie: cookie } });
  assert.equal(historyAfter.status, 404);
  const afterDelete = await fetch(server.base + "/api/conversations", { headers: { Cookie: cookie } });
  assert.deepEqual((await afterDelete.json()).conversations.map(item => item.id), [keep.id]);
  const search = await fetch(server.base + "/api/conversations/search?q=calculator", { headers: { Cookie: cookie } });
  assert.deepEqual((await search.json()).results, []);
  const folders = await fs.readdir(path.join(dataDir, "sessions"));
  const folder = folders.find(name => name.endsWith(conversation.id.replaceAll("-", "")));
  assert.ok(folder);
  for (const file of ["chat-history.jsonl", "brain-state.json", "brain.md"]) {
    assert.doesNotMatch(await fs.readFile(path.join(dataDir, "sessions", folder, file), "utf8"), /open calculator/i);
  }
  const headers = { Cookie: cookie, "Content-Type": "application/json" };
  const remove = id => fetch(server.base + "/api/conversations/" + id, {
    method: "DELETE", headers, body: JSON.stringify({ confirm: true }),
  });
  assert.equal((await remove(keep.id)).status, 200);
  const list = async base => (await (await fetch(base + "/api/conversations", { headers })).json()).conversations;
  assert.deepEqual(await list(server.base), []);
  const next = await fetch(server.base + "/api/chat", {
    method: "POST", headers, body: JSON.stringify({ message: "list running apps", conversationId: "default" }),
  });
  assert.equal(next.status, 200);
  const history = await fetch(server.base + "/api/history?conversationId=default", { headers });
  assert.deepEqual((await history.json()).messages.map(m => m.role), ["user", "assistant"]);
  assert.equal((await remove("default")).status, 200);
  await stopServer(server.child);
  const restarted = await startServer(t, dataDir);
  assert.deepEqual(await list(restarted.base), []);
});
