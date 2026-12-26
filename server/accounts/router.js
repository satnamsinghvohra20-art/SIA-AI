const { Router } = require("express");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { OAuth2Client } = require("google-auth-library");
const auth = require("../auth");
const { createAccountStore } = require("./store");
const { createPassword, matchesPassword } = require("./password");
const { createPresence, deviceLabel, ONLINE_MS } = require("./presence");
const support = require("./support");

const google = new OAuth2Client();
const CHALLENGE_MS = 10 * 60 * 1000;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const COOKIE = "sia_google_challenge";
const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" };
const digest = value => createHash("sha256").update(value).digest("hex");
const issue = (status, message) => Object.assign(new Error(message), { accountStatus: status });

async function verifyGoogle(credential, clientId) {
  const ticket = await google.verifyIdToken({ idToken: credential, audience: clientId });
  return ticket.getPayload();
}

function sessionFor(directory, cookie) {
  if (!/^member-[a-f0-9]{64}$/.test(cookie || "")) return null;
  const key = digest(cookie);
  for (const account of directory.accounts) {
    if (account.access === "blocked" || (!account.username && !directory.clientId)) continue;
    const session = account.sessions.find(item => item.key === key && !item.endedAt && item.expiresAt > Date.now());
    if (session) return { account, session };
  }
  return null;
}

function endSession(session, reason) {
  if (session.endedAt || session.expiresAt <= Date.now()) return;
  session.endedAt = Date.now();
  session.reason = reason;
  delete session.key;
}

function profile({ id, name, email, username, access, lastLogin, loginCount }) {
  return { id, name, email, username, provider: username ? "sia" : "google", access, lastLogin, loginCount };
}

function applyApprovalPolicy(directory) {
  if (directory.autoApprove === false) return;
  for (const account of directory.accounts) {
    if (account.access === "pending") account.access = "approved";
  }
}

function firstSignIn(account) {
  if (Number.isFinite(account.firstLogin)) return account.firstLogin;
  // Older records retain only the latest 20 sessions. Never label an
  // incomplete history's oldest remaining session as the first sign-in.
  if (account.loginCount !== account.sessions.length) return null;
  return account.sessions.at(-1)?.startedAt ?? null;
}

function publicAccount(account, presence) {
  return {
    ...profile(account),
    firstLogin: firstSignIn(account),
    // Every Google sign-in, including legacy records, requires email_verified.
    // This reports Google's claim at sign-in, not present mailbox ownership.
    googleEmailVerifiedAt: !account.username && account.subject && account.email ? account.lastLogin : null,
    sessions: account.sessions.map(({ id, startedAt, expiresAt, endedAt, reason, device }) => {
      const status = reason || (expiresAt > Date.now() ? "active" : "expired");
      const live = status === "active" && !endedAt && account.access !== "blocked" ? presence.current(id) : null;
      return { id, startedAt, expiresAt, endedAt, status, device: device || null,
        online: Boolean(live), currentDevice: live?.device || null };
    }),
  };
}

function createAccountsRouter({ store = createAccountStore(), verify = verifyGoogle, loginLimiter, signupLimiter = loginLimiter, chatLimiter, answer }) {
  const router = Router();
  const challenges = new Map();
  const running = new Map();
  const presence = createPresence();
  setInterval(presence.sweep, ONLINE_MS).unref();
  const update = mutate => store.update("directory", directory => {
    applyApprovalPolicy(directory);
    const result = mutate(directory);
    // Clear the measurement on session changes, including sign-out,
    // revocation, removal of old sessions and Google client changes.
    for (const account of directory.accounts) if (account.support) support.expire(account);
    return result;
  });
  const read = async () => {
    const directory = await store.read("directory");
    // Older installations had no setting and may have a waiting list.
    if ((directory.autoApprove !== false && directory.accounts.some(item => item.access === "pending")) ||
        directory.accounts.some(item => item.support?.some(row => !row.endedAt && row.expiresAt <= Date.now()))) {
      return update(current => current);
    }
    return directory;
  };
  const route = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      res.status(error.accountStatus || 503).json({ error: error.accountStatus ? error.message : "SIA account storage is temporarily unavailable." });
    }
  };
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store, private");
    if (!auth.authEnabled()) return res.status(403).json({ error: "Set an owner password before enabling Google login." });
    if (req.method !== "GET" && (!req.is("application/json") || req.get("X-SIA-Accounts") !== "1" ||
        (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin"))) {
      return res.status(403).json({ error: "Use the SIA accounts page to continue." });
    }
    next();
  });

  router.hasMember = async req => {
    const cookie = req.cookies?.[auth.AUTH_COOKIE];
    return /^member-[a-f0-9]{64}$/.test(cookie || "") && Boolean(sessionFor(await read(), cookie));
  };
  router.get("/current", route(async (req, res) => {
    if (auth.isOwner(req)) return res.json({ role: "owner" });
    const directory = await read();
    const member = sessionFor(directory, req.cookies?.[auth.AUTH_COOKIE]);
    if (member) return res.json({ role: "member", profile: profile(member.account), sessionId: member.session.id,
      supportActive: support.history(member.account).some(item => !item.endedAt),
      session: { remembered: member.session.remembered ?? null, expiresAt: member.session.expiresAt } });
    res.json({ role: "visitor", googleEnabled: Boolean(directory.clientId), autoApprove: directory.autoApprove !== false });
  }));

  router.post("/presence", route(async (req, res) => {
    const { tab, sequence, visible } = req.body || {};
    if (typeof tab !== "string" || !REQUEST_ID.test(tab) || !Number.isSafeInteger(sequence) ||
        sequence < 1 || typeof visible !== "boolean") throw issue(400, "Invalid tab update.");
    const cookie = req.cookies?.[auth.AUTH_COOKIE];
    if (!/^member-[a-f0-9]{64}$/.test(cookie || "")) throw issue(401, "Please sign in again.");
    const member = sessionFor(await read(), cookie);
    if (!member || member.session.id !== req.get("X-SIA-Member-Session")) throw issue(401, "Your sign-in changed.");
    presence.record(member.session.id, { tab, sequence, visible }, deviceLabel(req.get("User-Agent")));
    res.json({ access: member.account.access });
  }));

  function newAccount(directory, identity) {
    if (directory.accounts.length >= 500) throw issue(409, "New sign-ins are full. Contact the SIA owner.");
    const access = directory.autoApprove === false ? "pending" : "approved";
    const account = { id: randomUUID(), ...identity, access, sessions: [], loginCount: 0 };
    directory.accounts.push(account);
    return account;
  }

  async function signIn(req, res, findUser) {
    const cookie = "member-" + randomBytes(32).toString("hex");
    const remembered = req.body?.rememberDevice === true;
    const now = Date.now();
    const result = await update(directory => {
      const user = findUser(directory);
      if (user.access === "blocked") throw issue(403, "Your SIA access is blocked. Contact the SIA owner.");
      const previous = sessionFor(directory, req.cookies?.[auth.AUTH_COOKIE]);
      if (previous) endSession(previous.session, "signed out");
      user.firstLogin = user.loginCount === 0 ? now : firstSignIn(user);
      user.lastLogin = now;
      user.loginCount++;
      user.sessions.unshift({ id: randomUUID(), key: digest(cookie), startedAt: now, expiresAt: now + auth.AUTH_MAX_AGE_MS, remembered,
        device: deviceLabel(req.get("User-Agent")) });
      user.sessions.length = Math.min(user.sessions.length, 20);
      return profile(user);
    });
    res.clearCookie(COOKIE, cookieOptions);
    auth.setSignInCookie(res, cookie, remembered);
    res.json({ ok: true, profile: result });
  }

  function credentials(req) {
    if (auth.isOwner(req)) throw issue(409, "Sign out of the owner account before switching users.");
    const { username, password } = req.body || {};
    if (typeof username !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{2,31}$/.test(username.trim()) ||
        /^(?:admin|administrator|owner|sia|root|support)$/i.test(username.trim())) {
      throw issue(400, "Choose a username of 3–32 characters. Start with a letter and use letters, digits, _ or -.");
    }
    if (typeof password !== "string" || password.trim().length < 12 || password.length > 128) {
      throw issue(400, "Use a SIA password of 12–128 characters.");
    }
    return { username: username.trim().toLowerCase(), password };
  }

  router.post("/register", signupLimiter, route(async (req, res) => {
    const { username, password } = credentials(req);
    const secret = await createPassword(password);
    await signIn(req, res, directory => {
      if (directory.accounts.some(row => row.username === username)) throw issue(409, "Choose another username or sign in.");
      return newAccount(directory, { username, secret });
    });
  }));
  router.post("/sign-in", loginLimiter, route(async (req, res) => {
    const { username, password } = credentials(req);
    const account = (await read()).accounts.find(row => row.username === username);
    if (!await matchesPassword(password, account?.secret)) throw issue(401, "Incorrect SIA username or password.");
    await signIn(req, res, directory => {
      const user = directory.accounts.find(row => row.id === account.id);
      if (!user || user.secret?.key !== account.secret.key) throw issue(401, "Please sign in again.");
      return user;
    });
  }));

  // Only the signed-in member can close an empty SIA account. Require a
  // fresh password check and explicit deletion of any chats first.
  router.post("/close", loginLimiter, route(async (req, res) => {
    const key = await approved(req);
    const cookie = req.cookies?.[auth.AUTH_COOKIE];
    const member = sessionFor(await read(), cookie);
    const password = req.body?.password;
    if (!member?.account.username || typeof password !== "string" || password.length > 128 ||
        !await matchesPassword(password, member.account.secret)) throw issue(403, "Check your SIA password.");
    if (running.has(key) || (await store.read(key)).chats.length) throw issue(409, "Delete your saved chats before closing this account.");
    await update(directory => {
      const current = sessionFor(directory, cookie);
      if (!current || current.account.id !== member.account.id || running.has(key)) throw issue(409, "Account changed. Please try again.");
      directory.accounts = directory.accounts.filter(row => row.id !== current.account.id);
    });
    auth.clearAuthCookie(res);
    res.json({ ok: true });
  }));

  router.post("/challenge", loginLimiter, route(async (req, res) => {
    if (auth.isOwner(req)) throw issue(409, "Sign out of the owner account before switching users.");
    const { clientId, autoApprove } = await read();
    if (!clientId) throw issue(409, "The owner has not enabled Google sign-in.");
    for (const [key, item] of challenges) if (item.until <= Date.now()) challenges.delete(key);
    if (challenges.size >= 1000) throw issue(429, "Too many sign-in attempts. Try again later.");
    const nonce = randomBytes(32).toString("hex");
    // Each open sign-in page gets a one-time nonce. A second tab must not
    // overwrite the proof tying the first nonce to the same browser.
    const previous = req.cookies?.[COOKIE];
    const binding = /^[a-f0-9]{64}$/.test(previous || "") ? previous : randomBytes(32).toString("hex");
    challenges.set(nonce, { clientId, binding, until: Date.now() + CHALLENGE_MS });
    res.cookie(COOKIE, binding, { ...cookieOptions, sameSite: "strict", maxAge: CHALLENGE_MS });
    res.json({ clientId, nonce, autoApprove: autoApprove !== false });
  }));

  router.post("/google", loginLimiter, route(async (req, res) => {
    if (auth.isOwner(req)) throw issue(409, "Sign out of the owner account before switching users.");
    const { nonce, credential } = req.body || {};
    const challenge = challenges.get(nonce);
    if (!challenge || req.cookies?.[COOKIE] !== challenge.binding || challenge.until <= Date.now()) {
      throw issue(403, "The sign-in request expired. Reload this page and try again.");
    }
    challenges.delete(nonce);
    if (typeof credential !== "string" || !credential || credential.length > 16384) throw issue(400, "Missing Google sign-in response.");
    let claims;
    try { claims = await verify(credential, challenge.clientId); }
    catch { throw issue(401, "Google sign-in could not be verified. Reload and try again."); }
    if (!claims || claims.nonce !== nonce || claims.aud !== challenge.clientId ||
        !["accounts.google.com", "https://accounts.google.com"].includes(claims.iss) ||
        !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() ||
        typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255 ||
        claims.email_verified !== true || typeof claims.email !== "string" ||
        !claims.email.includes("@") || claims.email.length > 320) {
      throw issue(401, "A verified Google account is required. Reload and try again.");
    }
    await signIn(req, res, directory => {
      if (directory.clientId !== challenge.clientId) throw issue(409, "Google login settings changed. Reload the page.");
      const user = directory.accounts.find(item => item.subject === claims.sub) || newAccount(directory, { subject: claims.sub });
      user.email = claims.email;
      user.name = typeof claims.name === "string" ? claims.name.trim().slice(0, 100) : "";
      return user;
    });
  }));

  const logout = route(async (req, res) => {
    const cookie = req.cookies?.[auth.AUTH_COOKIE];
    if (typeof cookie === "string" && /^member-[a-f0-9]{64}$/.test(cookie)) await update(directory => {
      const existing = sessionFor(directory, cookie);
      if (existing) endSession(existing.session, "signed out");
    });
    auth.clearAuthCookie(res);
    res.json({ ok: true });
  });
  router.post("/logout", logout);
  router.logout = logout;

  function supportMember(req, directory) {
    const member = sessionFor(directory, req.cookies?.[auth.AUTH_COOKIE]);
    if (!member || member.session.id !== req.get("X-SIA-Member-Session")) throw issue(401, "Sign in to the same member account again.");
    if (member.account.access !== "approved") throw issue(403, "Member approval is required.");
    return member;
  }
  const supportState = account => ({ history: support.history(account), now: Date.now() });
  router.get("/support", route(async (req, res) => {
    const member = supportMember(req, await read());
    res.json(supportState(member.account));
  }));
  router.post("/support/start", route(async (req, res) => {
    const state = await update(directory => {
      const member = supportMember(req, directory);
      support.request(member, req.body);
      return supportState(member.account);
    });
    res.json(state);
  }));
  router.post("/support/end", route(async (req, res) => {
    const state = await update(directory => {
      const member = supportMember(req, directory);
      support.change(member.account, req.body?.id, "cancel");
      return supportState(member.account);
    });
    res.json(state);
  }));

  router.use("/admin", auth.requireAuth);
  router.get("/admin", route(async (req, res) => {
    const directory = await read();
    res.json({ ownerSession: auth.ownerSession(req), clientId: directory.clientId, autoApprove: directory.autoApprove !== false,
      support: support.queue(directory),
      accounts: directory.accounts.map(account => publicAccount(account, presence)).sort((a, b) => b.lastLogin - a.lastLogin) });
  }));
  router.post("/admin/support", route(async (req, res) => {
    const { accountId, id, action } = req.body || {};
    if (!["acknowledge", "close"].includes(action)) throw issue(400, "Choose a support action.");
    await update(directory => {
      const account = directory.accounts.find(row => row.id === accountId);
      if (!account) throw issue(404, "Account not found.");
      support.change(account, id, action);
    });
    res.json({ ok: true });
  }));
  router.post("/admin/auto-approval", route(async (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== "boolean") throw issue(400, "Choose automatic or manual member approval.");
    await update(directory => {
      directory.autoApprove = enabled;
      applyApprovalPolicy(directory);
    });
    res.json({ ok: true, autoApprove: enabled });
  }));
  router.post("/admin/setup", loginLimiter, route(async (req, res) => {
    if (!auth.checkPassword(req.body?.password)) throw issue(403, "The SIA owner password is incorrect.");
    const id = req.body?.clientId;
    if (typeof id !== "string" || (id !== "" && !/^\d+-[a-zA-Z0-9_-]{3,200}\.apps\.googleusercontent\.com$/.test(id))) {
      throw issue(400, "Enter a Google Web application client ID ending in .apps.googleusercontent.com.");
    }
    await update(directory => {
      if (directory.clientId !== id) {
        for (const account of directory.accounts) {
          if (!account.username) for (const session of account.sessions) endSession(session, "revoked");
        }
        directory.clientId = id;
      }
    });
    res.json({ ok: true, googleEnabled: Boolean(id) });
  }));
  router.post("/admin/manage", route(async (req, res) => {
    const { accountId, action, sessionId } = req.body || {};
    await update(directory => {
      const account = directory.accounts.find(item => item.id === accountId);
      if (!account) throw issue(404, "Account not found.");
      if (action === "approve") account.access = "approved";
      else if (action === "block" || action === "revokeAll") {
        if (action === "block") account.access = "blocked";
        for (const session of account.sessions) endSession(session, "revoked");
      } else if (action === "revoke") {
        const session = account.sessions.find(item => item.id === sessionId);
        if (!session) throw issue(404, "Session not found.");
        endSession(session, "revoked");
      } else throw issue(400, "Unknown account action.");
    });
    res.json({ ok: true });
  }));

  async function approved(req) {
    const member = sessionFor(await read(), req.cookies?.[auth.AUTH_COOKIE]);
    if (!member) throw issue(401, "Please sign in again.");
    const expected = req.get("X-SIA-Member-Session");
    if (expected && expected !== member.session.id) throw issue(401, "Your sign-in changed. Reload this page.");
    if (member.account.access !== "approved") throw issue(403, "Waiting for the SIA owner to approve access.");
    return "member-" + member.account.id;
  }
  router.get("/chats", route(async (req, res) => {
    res.json(await store.read(await approved(req)));
  }));
  // Fetch just the selected conversation and a lightweight list. A recovering
  // tab can locate a reply by its request ID without re-running the model.
  router.post("/history", route(async (req, res) => {
    const key = await approved(req);
    const { chatId, requestId } = req.body || {};
    if (requestId != null && (typeof requestId !== "string" || !REQUEST_ID.test(requestId))) throw issue(400, "Invalid message request ID.");
    const pending = running.get(key);
    const { chats } = await store.read(key);
    const saved = requestId && chats.find(entry => entry.messages.some(m => m.requestId === requestId));
    const chat = saved || (chatId == null ? chats[0] : chats.find(item => item.id === chatId));
    res.json({
      chats: chats.map(({ id, title }) => ({ id, title })),
      chat: chat || null,
      requestStatus: !requestId ? null : saved ? "saved" : pending?.requestId === requestId ? "running" : "unknown",
    });
  }));
  router.post("/delete-chat", route(async (req, res) => {
    const key = await approved(req);
    const pending = running.get(key);
    if (pending && pending.chatId === req.body?.chatId) throw issue(409, "Wait for the reply before deleting this chat.");
    await store.update(key, data => {
      const index = data.chats.findIndex(chat => chat.id === req.body?.chatId);
      if (index < 0) throw issue(404, "Chat not found.");
      data.chats.splice(index, 1);
    });
    res.json({ ok: true });
  }));
  router.post("/chat", chatLimiter, route(async (req, res) => {
    const key = await approved(req);
    const { message, chatId, requestId, expectedMessageCount } = req.body || {};
    if (requestId != null && (typeof requestId !== "string" || !REQUEST_ID.test(requestId))) throw issue(400, "Invalid message request ID.");
    if (typeof message !== "string" || !message.trim() || message.length > 4000) throw issue(400, "Enter a message up to 4,000 characters.");
    if (running.has(key)) throw issue(409, "Wait for your current reply to finish.");
    running.set(key, { chatId, requestId });
    try {
      const { chats } = await store.read(key);
      if (requestId) {
        const original = chats.find(chat => chat.messages.some(m => m.requestId === requestId));
        if (original) {
          const turn = original.messages.find(m => m.requestId === requestId);
          if (turn.content !== message.trim() || (chatId ? chatId !== original.id : turn !== original.messages[0])) {
            throw issue(409, "This request ID has already been used for a different message.");
          }
          return res.json({ chat: original });
        }
      }
      const current = chatId ? chats.find(chat => chat.id === chatId) : null;
      if (chatId && !current) throw issue(404, "Chat not found.");
      if (!chatId && chats.length >= 25) throw issue(409, "Delete a previous chat to start another one.");
      const previous = current?.messages || [];
      if (expectedMessageCount !== undefined && previous.length !== expectedMessageCount) {
        throw issue(409, "This chat changed in another tab. Check the latest messages before sending.");
      }
      if (previous.length >= 100) throw issue(409, "Start a new chat to continue.");
      const user = { role: "user", content: message.trim(), at: Date.now() };
      if (requestId) user.requestId = requestId;
      let text;
      try {
        text = await answer({
          model: "openrouter/free", strictModel: true, max_tokens: 750,
          messages: [{ role: "system", content: "You are SIA, a helpful text assistant. You cannot control devices, access accounts, or perform external actions in this chat." },
            ...previous.slice(-12).concat(user).map(({ role, content }) => ({ role, content }))],
        });
      } catch { throw issue(503, "Free chat is unavailable right now. Try again later."); }
      if (typeof text !== "string" || !text.trim()) throw issue(503, "No reply was available. Try again.");
      if (await approved(req) !== key) throw issue(403, "Access changed. Sign in again.");
      const reply = { role: "assistant", content: text.trim().slice(0, 12000), at: Date.now() };
      const chat = await store.update(key, data => {
        if (requestId && data.chats.some(entry => entry.messages.some(m => m.requestId === requestId))) {
          throw issue(409, "This message was already saved.");
        }
        const existing = chatId ? data.chats.find(item => item.id === chatId) : null;
        if (chatId && (!existing || existing.messages.length !== previous.length)) throw issue(409, "This chat changed. Refresh to continue.");
        if (!chatId && data.chats.length >= 25) throw issue(409, "Delete a previous chat to start another one.");
        const record = existing || { id: randomUUID(), title: user.content.slice(0, 72), messages: [] };
        if (existing) data.chats.splice(data.chats.indexOf(existing), 1);
        data.chats.unshift(record);
        record.messages.push(user, reply);
        return record;
      });
      res.json({ chat });
    } finally { running.delete(key); }
  }));
  return router;
}

module.exports = { createAccountsRouter, verifyGoogle };
