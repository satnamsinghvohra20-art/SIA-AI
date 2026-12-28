const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { createAccountStore } = require("../server/accounts/store");
const { configureOwner } = require("../scripts/configureGoogleOwner");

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

test("default Google-only workspace isolates verified members and rejects obsolete entry points and revoked sessions", { timeout: 100000 }, async t => {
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
  const login = async (sub, expected, variant = "", rememberDevice = false) => {
    const { nonce } = await call("/api/accounts/challenge", 200, {});
    const data = { nonce, credential: ["test-identity", nonce, sub, variant].join("|"), rememberDevice };
    await call("/api/accounts/google", expected, data);
    return data;
  };
  await login("fixture", 200, "", true);
  const guestCookie = jar.get("sia_auth");
  const first = await call("/api/accounts/current", 200);
  assert.equal(first.role, "member");
  assert.match(await call("/", 200), /id="member"/);
  const session = { "X-SIA-Member-Session": first.sessionId };
  await call("/api/conversations", 401);
  await call("/api/accounts/admin", 401);
  await call("/api/voice-command", 401, {});
  await call("/api/accounts/chat", 401, { message: "Hello" });
  const { chat } = await call("/api/accounts/chat", 200, { message: "Hello" }, session);
  assert.equal(chat.messages[1].content, "Fixture reply to Hello");
  await call("/api/accounts/logout", 200, {});
  await call("/api/accounts/chats", 401, null, { cookie: guestCookie, ...session });
  await login("second", 200);
  const second = await call("/api/accounts/current", 200);
  const other = { "X-SIA-Member-Session": second.sessionId };
  await call("/api/accounts/chats", 401, null, session);
  assert.deepEqual((await call("/api/accounts/chats", 200, null, other)).chats, []);
  await call("/api/accounts/delete-chat", 404, { chatId: chat.id }, other);
  await call("/api/logout", 200, {});
  await login("fixture", 200);
  const restored = await call("/api/accounts/current", 200);
  assert.equal((await call("/api/accounts/chats", 200, null, {
    "X-SIA-Member-Session": restored.sessionId,
  })).chats[0].id, chat.id);
  await call("/api/accounts/logout", 200, {});
  await login("selected", 401, "unverified");
  await login("selected", 401, "wrong-client");
  assert.equal((await store.read("owner")).sessions.length, 0);
  await call("/api/conversations", 401);
  const payload = await login("selected", 200, "", true);
  const previous = jar.get("sia_auth");
  assert.equal((await call("/api/accounts/current", 200)).role, "owner");
  assert.match(await call("/", 200), /id="app-root"/);
  await call("/api/conversations", 200);
  await call("/api/accounts/admin", 401);
  await call("/api/accounts/logout", 200, {});
  await call("/api/conversations", 401, null, { cookie: previous });
  await call("/api/accounts/google", 403, payload);
  await login("selected", 200);
  await store.update("owner", data => { data.sessions[0].expiresAt = Date.now() - 1000; });
  await call("/api/conversations", 401);
  assert.match(await call("/", 200), /id="google-button"/);
});
