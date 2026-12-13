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

async function startServer(t, dataDir) {
  const child = spawn(process.execPath, [serverPath], {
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
        if ((await fetch(`${base}/api/health`)).ok) return { child, base };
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

  const backupResponse = await fetch(`${server.base}/api/memory/export`, { headers: { Cookie: cookie } });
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

  const staleSearch = await fetch(`${server.base}/api/conversations/search?q=screenshot`, { headers: { Cookie: cookie } });
  assert.equal(staleSearch.status, 200);
  assert.deepEqual((await staleSearch.json()).results, [], "deleted replies should not remain in transcript search");
});
