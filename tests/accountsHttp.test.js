const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createAccountStore } = require("../server/accounts/store");

test("SIA and Google members get isolated chats and the owner manages access without receiving credentials", { timeout: 65000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-members-"));
  const password = "isolated-owner-only";
  const clientId = "123456789-fixture.apps.googleusercontent.com";
  let child, base, output = "";
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = new Promise(resolve => child.once("exit", resolve));
      child.kill();
      await done;
    }
  }
  t.after(async () => { await stop(); await fs.rm(dir, { recursive: true, force: true }); });
  async function boot() {
    base = null;
    output = "";
    child = spawn(process.execPath, ["--require", path.join(__dirname, "helpers/googleAccounts.cjs"), "server/index.js", "--local-accounts"], {
      cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"], env: {
        ...process.env, NODE_ENV: "production", PORT: "0", HOST: "127.0.0.1",
        SIA_PASSWORD: password, SESSION_SECRET: "account-test-secret-only",
        OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", RUNWAYML_API_SECRET: "",
        NEON_DATABASE_URL: "", DATABASE_URL: "", SIA_DATA_DIR: dir,
        RAILWAY_VOLUME_MOUNT_PATH: dir, RAILWAY_SERVICE_ID: "account-test",
        SIA_FREE_ONLY: "true",
      },
    });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-20000); });
    for (let i = 0; i < 250 && !base; i++) {
      assert.equal(child.exitCode, null, output);
      const entry = output.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } })
        .find(item => item.event === "server.lifecycle" && item.action === "startup");
      if (entry?.port) base = "http://127.0.0.1:" + entry.port;
      else await delay(100);
    }
    assert.ok(base, output);
  }
  await boot();

  function browser() {
    const cookies = new Map();
    return async (route, body, expected = 200, overrides = {}) => {
      let res;
      try {
        res = await fetch(base + (route.startsWith("/") ? route : "/api/accounts/" + route), {
          method: body ? "POST" : "GET",
          headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1", cookie: [...cookies.values()].join("; "), ...overrides },
          body: body && JSON.stringify(body),
        });
      } catch (error) {
        throw new Error("Account test request failed for " + route + " at " + base + ": " + error.message + "\nChild exit: " + child?.exitCode + "\nServer output:\n" + output, { cause: error });
      }
      for (const header of res.headers.getSetCookie()) {
        const record = header.split(";")[0];
        cookies.set(record.split("=")[0], record);
        if (record.startsWith("sia_auth=") && record !== "sia_auth=") {
          assert.ok(/HttpOnly.*Secure.*SameSite=Lax/.test(header));
          if (body?.rememberDevice === true) {
            assert.ok(header.includes("Max-Age=2592000;"));
            assert.ok(header.includes("Expires="));
          } else {
            assert.ok(!/Max-Age=|Expires=/i.test(header), "Sign-in must be session only without explicit opt-in");
          }
        }
      }
      assert.equal(res.status, expected, route + " returned HTTP " + res.status);
      if (res.headers.get("content-type")?.includes("text/html")) {
        assert.match(res.headers.get("cache-control"), /no-store/);
        return res.text();
      }
      return res.json();
    };
  }
  const owner = browser(), a = browser(), b = browser(), other = browser();
  for (const path of ["/", "/index.html", "/login.html", "/member.html", "/accounts.html"]) {
    const page = await a(path);
    assert.match(page, /data-view="login"/, path);
    assert.doesNotMatch(page, /app\.js\?|id="app-root"|id="workspace"|id="accounts"/);
  }
  await a("admin", null, 401);
  await a("challenge", {}, 409);
  await owner("/api/login", { password });
  assert.match(await owner("/"), /id="app-root"/);
  assert.match(await owner("/accounts.html"), /data-view="owner"/);
  assert.equal((await owner("current")).role, "owner");
  assert.equal((await owner("admin")).ownerSession.remembered, false);
  const rememberedOwner = browser();
  await rememberedOwner("/api/login", { password, rememberDevice: true });
  assert.equal((await rememberedOwner("admin")).ownerSession.remembered, true);
  await rememberedOwner("logout", {});
  await rememberedOwner("admin", null, 401);
  await owner("admin/setup", { password, clientId }, 403, { "X-SIA-Accounts": "" });
  await owner("admin/setup", { password: "wrong", clientId }, 403);
  await owner("admin/setup", { password, clientId: "not-a-client" }, 400);
  await owner("admin/setup", { password, clientId });
  await owner("challenge", {}, 409);
  assert.equal((await a("current")).googleEnabled, true);
  async function enter(user, name, status = 200, variant = "") {
    const challenge = await user("challenge", {});
    assert.equal(challenge.clientId, clientId);
    const nonce = challenge.nonce;
    return user("google", { nonce, credential: ["test-identity", nonce, name, variant].join("|") }, status);
  }
  const { nonce } = await a("challenge", {});
  const attempt = { nonce, credential: "test-identity|" + nonce + "|ignored" };
  await b("google", attempt, 403);
  await a("google", { ...attempt, credential: "test-identity|wrong|ignored" }, 401);
  await a("google", attempt, 403);
  await a("admin/manage", { accountId: "a", action: "approve" }, 401);
  await enter(a, "ignored", 401, "wrong-client");
  await enter(a, "ignored", 401, "unverified");
  assert.equal((await owner("admin")).accounts.length, 0);

  const firstTab = await a("challenge", {});
  const secondTab = await a("challenge", {});
  assert.notEqual(firstTab.nonce, secondTab.nonce);
  const first = (await a("google", { nonce: firstTab.nonce, credential: "test-identity|" + firstTab.nonce + "|alpha", rememberDevice: true },
    200, { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; PrivateBrowserInfo) Chrome/123.0 Safari/537 Edg/123.0" })).profile;
  assert.equal((await a("current")).profile.id, first.id);
  assert.equal((await a("current")).session.remembered, true);
  assert.equal((await owner("admin")).accounts.length, 1);
  assert.equal(first.access, "approved");
  assert.equal((await owner("admin")).autoApprove, true);
  assert.deepEqual((await a("chats")).chats, []);
  await a("admin/auto-approval", { enabled: false }, 401);
  await owner("admin/auto-approval", { enabled: "false" }, 400);
  await owner("admin/auto-approval", { enabled: false });
  const second = (await enter(b, "beta")).profile;
  assert.equal(second.access, "pending");
  const supportHeader = { "X-SIA-Member-Session": (await a("current")).sessionId };
  const betaHeader = { "X-SIA-Member-Session": (await b("current")).sessionId };
  const ticket = { topic: "connection", latencyMs: 80, approved: true, previousId: null };
  await b("support/start", ticket, 403, betaHeader);
  await a("support/start", ticket, 401);
  await owner("support/start", ticket, 401, supportHeader);
  await a("support/start", { ...ticket, approved: false }, 400, supportHeader);
  await a("support/start", ticket, 403, { ...supportHeader, "Sec-Fetch-Site": "cross-site" });
  const supportId = (await a("support/start", ticket, 200, supportHeader)).history[0].id;
  const supportAction = { accountId: first.id, id: supportId, action: "acknowledge" };
  await a("admin/support", supportAction, 401);
  assert.equal((await owner("admin")).support.open[0].id, supportId);
  await owner("admin/support", { ...supportAction, action: "start" }, 400);
  await owner("admin/support", supportAction);
  assert.equal((await a("support", null, 200, supportHeader)).history[0].status, "acknowledged");
  assert.equal((await b("current")).session.remembered, false);
  await b("chats", null, 403);
  await b("chat", { message: "hello" }, 403);
  const manage = (account, action, sessionId) => owner("admin/manage", { accountId: account.id, action, sessionId });
  await owner("admin/auto-approval", { enabled: true });
  assert.equal((await b("current")).profile.access, "approved");
  assert.deepEqual((await b("support", null, 200, betaHeader)).history, []);
  await b("support/end", { id: supportId }, 404, betaHeader);
  await b("support", null, 401, supportHeader);
  await a("support/end", { id: supportId }, 200, supportHeader);
  await owner("admin/support", supportAction, 409);
  const endedSupport = (await owner("admin")).support;
  assert.equal(endedSupport.open.length, 0);
  assert.equal(endedSupport.recent[0].status, "cancelled");
  assert.ok(!("latencyMs" in endedSupport.recent[0]));
  await a("support/start", ticket, 409, supportHeader);
  await b("support/start", ticket, 200, betaHeader);
  assert.equal((await b("current")).supportActive, true);
  assert.deepEqual((await b("chats")).chats, []);
  for (const route of ["admin", "/api/conversations", "/api/history", "/api/desktop-companion/status", "/api/media/config"]) {
    await a(route, null, 401);
  }
  for (const route of ["/api/device/command", "/api/chat", "/api/desktop-companion/pair", "/api/browser-companion/pair", "admin/manage"]) {
    await a(route, { instruction: "show system info", action: "approve" }, 401);
  }
  await a("chat", { message: "Unreachable" }, 503);
  assert.deepEqual((await a("chats")).chats, []);
  const requestId = require("node:crypto").randomUUID();
  const firstRequest = { message: "private question", requestId, expectedMessageCount: 0 };
  const { chat } = await a("chat", firstRequest);
  assert.equal(chat.messages[1].content, "Fixture reply to private question");
  assert.deepEqual((await a("chat", firstRequest)).chat, chat, "retry must not save another conversation");
  await a("chat", { ...firstRequest, message: "another prompt" }, 409);
  await a("chat", { message: "wrong version", chatId: chat.id, expectedMessageCount: 0 }, 409);
  await a("chat", { message: "bad ID", requestId: "invalid" }, 400);
  await a("history", { requestId: [requestId] }, 400);
  await a("delete-chat", {}, 404);
  const recovered = await a("history", { requestId, chatId: "" });
  assert.equal(recovered.requestStatus, "saved");
  assert.deepEqual(recovered.chat, chat);
  assert.deepEqual(recovered.chats, [{ id: chat.id, title: chat.title }]);
  const wrongMember = await b("history", { requestId, chatId: chat.id });
  assert.deepEqual(wrongMember, { requestStatus: "unknown", chat: null, chats: [] });
  const stale = { "X-SIA-Member-Session": (await a("current")).sessionId };
  const pulse = { tab: require("node:crypto").randomUUID(), sequence: 1, visible: true };
  await other("presence", pulse, 401, stale);
  await a("presence", pulse, 401);
  await b("presence", pulse, 401, stale);
  await a("presence", { ...pulse, visible: "true" }, 400, stale);
  await a("presence", pulse, 403, { ...stale, "Sec-Fetch-Site": "cross-site" });
  const session = async () => (await owner("admin")).accounts.find(row => row.id === first.id).sessions.find(row => row.id === stale["X-SIA-Member-Session"]);
  assert.equal((await session()).online, false);
  assert.equal((await session()).device, "Edge on Windows");
  const report = await a("presence", pulse, 200, { ...stale, "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Edg/123.0" });
  assert.deepEqual(report, { access: "approved" });
  assert.equal((await session()).online, true);
  assert.equal((await session()).currentDevice, "Edge on Windows");
  await a("presence", { ...pulse, sequence: 2, visible: false }, 200, stale);
  assert.equal((await session()).online, false);
  await a("presence", { ...pulse, sequence: 3 }, 200, stale);
  await b("history", {}, 401, stale);
  await b("chat", { message: "From a stale tab" }, 401, stale);
  await b("delete-chat", { chatId: chat.id }, 401, stale);
  assert.equal((await a("history", { chatId: "" })).chat, null, "an empty new chat must remain selected");
  assert.equal((await b("chats")).chats.length, 0);
  await b("chat", { message: "different", chatId: chat.id }, 404);
  await b("delete-chat", { chatId: chat.id }, 404);
  await enter(other, "alpha");
  assert.deepEqual((await other("chats")).chats[0], chat);
  const admin = await owner("admin");
  assert.doesNotMatch(JSON.stringify(admin), /test-identity|private question|member-|subject|credential|sessionKey|"key":/);
  const user = admin.accounts.find(item => item.id === first.id);
  assert.equal(user.loginCount, 2);
  assert.equal(user.firstLogin, first.lastLogin);
  assert.equal(user.googleEmailVerifiedAt, user.lastLogin);
  assert.equal(user.email, "alpha@example.test");
  assert.deepEqual(Object.keys(user).sort(), [
    "access", "email", "firstLogin", "googleEmailVerifiedAt", "id", "lastLogin", "loginCount", "name", "provider", "sessions",
  ]);
  assert.ok(user.sessions.every(s => Object.keys(s).every(k => ["id", "startedAt", "expiresAt", "endedAt", "status", "device", "online", "currentDevice"].includes(k))));
  assert.equal(user.sessions.filter(s => s.online).length, 1);
  const otherSession = { "X-SIA-Member-Session": (await other("current")).sessionId };
  await other("presence", pulse, 200, otherSession);
  assert.equal(user.sessions.filter(s => s.status === "active").length, 2);
  await manage(first, "revoke", user.sessions[0].id);
  assert.equal((await owner("admin")).accounts.find(row => row.id === first.id).sessions[0].online, false);
  await other("presence", pulse, 401, otherSession);
  await other("chats", null, 401);
  assert.equal((await a("chats")).chats.length, 1);
  await stop();
  assert.doesNotMatch(output, /test-identity|private question|alpha@example\.test/);
  // Upgrade a directory from the version that required manual approval.
  const directoryFile = path.join(dir, "accounts", "directory.json");
  const legacy = JSON.parse(await fs.readFile(directoryFile, "utf8"));
  assert.doesNotMatch(JSON.stringify(legacy), /PrivateBrowserInfo|Mozilla|Edg\/123|currentDevice|"online"/);
  assert.ok(!JSON.stringify(legacy).includes(pulse.tab));
  delete legacy.accounts.find(row => row.id === first.id).sessions[1].device;
  delete legacy.accounts.find(row => row.id === first.id).sessions[1].remembered;
  delete legacy.autoApprove;
  for (const row of legacy.accounts) delete row.firstLogin;
  const waitingMember = legacy.accounts.find(row => row.id === second.id);
  waitingMember.access = "pending";
  waitingMember.loginCount = 27; // Earliest session is missing from this older record.
  await fs.writeFile(directoryFile, JSON.stringify(legacy));
  await boot();
  assert.equal((await b("current")).profile.access, "approved");
  assert.equal((await session()).device, null);
  assert.equal((await a("current")).session.remembered, null);
  assert.equal((await session()).online, false);
  assert.equal((await owner("admin")).autoApprove, true);
  const migrated = JSON.parse(await fs.readFile(directoryFile, "utf8"));
  const recoveredDirectory = (await owner("admin")).accounts;
  assert.equal(recoveredDirectory.find(row => row.id === first.id).firstLogin, first.lastLogin);
  assert.equal(recoveredDirectory.find(row => row.id === second.id).firstLogin, null);
  assert.equal(migrated.accounts.find(row => row.id === second.id).access, "approved");
  await other("chats", null, 401);
  // Exercise stale-tab rejection after the restart, with a fresh login
  // failure budget separate from the invalid-credential cases above.
  const staleLogin = await other("challenge", {});
  await enter(other, "beta");
  await other("google", { nonce: staleLogin.nonce, credential: "test-identity|" + staleLogin.nonce + "|other" }, 403);
  assert.equal((await other("current")).profile.id, second.id);
  await other("logout", {});
  assert.equal((await a("chats")).chats[0].id, chat.id);
  assert.equal((await a("chat", firstRequest)).chat.id, chat.id);
  assert.equal((await a("history", { requestId })).chats.length, 1);
  await a("delete-chat", { chatId: chat.id });
  assert.deepEqual((await a("chats")).chats, []);
  assert.equal((await a("history", { requestId })).requestStatus, "unknown");
  const local = browser(), fresh = browser();
  const signup = { username: "Member_41", password: "only-used-for-fixtures" };
  await local("register", { ...signup, username: "Owner" }, 400);
  await local("register", { ...signup, password: "short" }, 400);
  await local("register", signup, 403, { "Sec-Fetch-Site": "cross-site" });
  const newUser = (await local("register", { ...signup, rememberDevice: "true" })).profile;
  assert.equal((await local("current")).session.remembered, false);
  assert.equal(newUser.provider, "sia");
  assert.equal(newUser.username, "member_41");
  assert.equal(newUser.access, "approved");
  await fresh("register", { ...signup, username: "member_41" }, 409);
  assert.match(await local("/accounts.html"), /data-view="member"/);
  assert.match(await local("/"), /data-view="member"/);
  await local("admin", null, 401);
  await local("/api/conversations", null, 401);
  const localChat = (await local("chat", { message: "local message" })).chat;
  await local("close", { password: signup.password }, 409);
  await local("logout", {});
  await local("sign-in", { ...signup, password: "totally-wrong-password" }, 401);
  await local("sign-in", { ...signup, username: "MEMBER_41", rememberDevice: true }, 200, { "User-Agent": "Mozilla/5.0 (Linux; Android 13) Chrome/121.0 Mobile" });
  assert.deepEqual((await local("history", {})).chat, localChat);
  const currentLocal = await local("current");
  assert.equal(currentLocal.session.remembered, true);
  assert.equal((await local("current")).sessionId, currentLocal.sessionId);
  assert.ok(currentLocal.session.expiresAt > Date.now() + 29 * 86400000);
  const localAdmin = await owner("admin");
  assert.doesNotMatch(JSON.stringify([newUser, currentLocal, localAdmin]), /only-used-for-fixtures|scrypt|salt|secret|local message/);
  const localEntry = localAdmin.accounts.find(row => row.id === newUser.id);
  assert.equal(localEntry.sessions[0].device, "Chrome on Android phone");
  const localHeaders = { "X-SIA-Member-Session": currentLocal.sessionId };
  await local("presence", pulse, 200, localHeaders);
  assert.equal(localEntry.firstLogin, newUser.lastLogin);
  assert.equal(localEntry.googleEmailVerifiedAt, null);
  assert.deepEqual(Object.keys(localEntry).sort(), [
    "access", "firstLogin", "googleEmailVerifiedAt", "id", "lastLogin", "loginCount", "provider", "sessions", "username",
  ]);
  assert.equal(localEntry.loginCount, 2);
  assert.equal(localEntry.sessions[1].status, "signed out");
  await manage(newUser, "block");
  await local("presence", pulse, 401, localHeaders);
  assert.equal((await owner("admin")).accounts.find(row => row.id === newUser.id).sessions[0].online, false);
  await local("chats", null, 401);
  await local("sign-in", signup, 403);
  await manage(newUser, "approve");
  await local("sign-in", signup);
  await manage(first, "block");
  await a("chats", null, 401);
  await owner("admin/auto-approval", { enabled: false });
  await owner("admin/auto-approval", { enabled: true });
  await enter(a, "alpha", 403);
  assert.equal((await owner("admin")).accounts.find(row => row.id === first.id).access, "blocked");
  await manage(first, "approve");
  await enter(a, "alpha");
  await manage(first, "revokeAll");
  assert.equal((await a("current")).role, "visitor");
  await b("/api/logout", {});
  assert.equal((await b("current")).role, "visitor");
  assert.equal((await owner("admin")).support.open.length, 0);
  assert.equal((await owner("admin")).accounts.find(row => row.id === second.id).sessions[0].status, "signed out");
  await enter(b, "beta");
  await owner("admin/setup", { password, clientId: "" });
  assert.equal((await local("current")).profile.access, "approved");
  assert.deepEqual((await local("history", {})).chat, localChat);
  await local("delete-chat", { chatId: localChat.id });
  await local("close", { password: "wrong" }, 403);
  await local("close", { password: signup.password });
  await local("chats", null, 401);
  await local("sign-in", signup, 401);
  assert.equal((await owner("admin")).accounts.some(row => row.id === newUser.id), false);
  await owner("admin/auto-approval", { enabled: false });
  assert.equal((await fresh("register", signup)).profile.access, "pending");
  await fresh("history", {}, 403);
  await owner("admin/auto-approval", { enabled: true });
  assert.deepEqual((await fresh("history", {})).chats, []);
  await b("chats", null, 401);
  assert.equal((await b("current")).googleEnabled, false);
  const disk = await fs.readFile(path.join(dir, "accounts", "directory.json"), "utf8");
  assert.doesNotMatch(disk, /test-identity|member-|private question|isolated-owner-only|only-used-for-fixtures/);
  assert.match(disk, /scrypt-v1/);
});

test("account storage retries concurrent Neon updates without dropping either sign-in", async () => {
  let row;
  const sql = { async query(query, values) {
    if (query.startsWith("CREATE")) return [];
    if (query.startsWith("SELECT")) return row ? [{ ...row }] : [];
    if (query.startsWith("INSERT")) {
      row = { version: 1, state: JSON.stringify({ clientId: "", accounts: [{ id: "other" }] }) };
      return [];
    }
    assert.equal(values[2], row.version);
    row = { version: row.version + 1, state: values[1] };
    return [{ version: row.version }];
  } };
  const store = createAccountStore({ connectionString: "fixture", createClient: () => sql });
  await store.update("directory", data => data.accounts.push({ id: "new" }));
  assert.deepEqual((await store.read("directory")).accounts.map(a => a.id), ["other", "new"]);
  await assert.rejects(store.read("unknown"), /Invalid account/);
});
