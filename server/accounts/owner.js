"use strict";

const { Router } = require("express");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const auth = require("../auth");
const { createAccountStore } = require("./store");
const { installGoogleSignIn } = require("./google");

const issue = (accountStatus, message) => Object.assign(new Error(message), { accountStatus });
const digest = value => createHash("sha256").update(value).digest("hex");
function keyFor(req) {
  const cookie = req.cookies?.[auth.AUTH_COOKIE];
  return /^google-[a-f0-9]{64}$/.test(cookie || "") ? digest(cookie) : null;
}

function requireConfig(config) {
  if (!config || !config.clientId || typeof config.subject !== "string" || !config.subject ||
      !Array.isArray(config.sessions)) throw issue(503, "Owner sign-in is not configured.");
  return config;
}

const { installMemberChat } = require("./router");

// The lookup hash identifies an isolated record. The independent random
// session secret must also match. No directory scans or legacy credentials.
function memberToken(req) {
  const cookie = req.cookies?.[auth.AUTH_COOKIE];
  const match = /^guest-([a-f0-9]{64})-[a-f0-9]{64}$/.exec(cookie || "");
  return match && { record: "google-" + match[1], key: digest(cookie) };
}
function createOwnerRouter({ store = createAccountStore(), loginLimiter, verify, chatLimiter, answer }) {
  const router = Router();
  const read = async () => requireConfig(await store.read("owner"));
  const route = handle => async (req, res, next) => {
    try { await handle(req, res, next); }
    catch (error) {
      res.status(error.accountStatus || 503).json({
        error: error.accountStatus ? error.message : "Could not check owner access. Try again shortly.",
      });
    }
  };
  const signedIn = async req => {
    const key = keyFor(req);
    if (!key) return false;
    const owner = await read();
    return owner.sessions.some(row => row.key === key && row.expiresAt > Date.now());
  };
  async function member(req) {
    const token = memberToken(req);
    if (!token) return null;
    const config = await read();
    const account = await store.read(token.record);
    if (account.clientId !== config.clientId) return null;
    const session = account.sessions?.find(row => row.key === token.key && row.expiresAt > Date.now());
    if (!session) return null;
    return { account, session };
  }
  router.signedIn = signedIn;
  router.hasMember = async req => Boolean(await member(req));
  router.requireOwner = route(async (req, res, next) => {
    if (await signedIn(req)) return next();
    res.status(401).json({ error: "Google sign-in required.", authRequired: true });
  });
  router.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "GET" && (!req.is("application/json") || req.get("X-SIA-Accounts") !== "1" ||
        (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin"))) {
      return res.status(403).json({ error: "Use the SIA sign-in page." });
    }
    next();
  });
  router.get("/current", route(async (req, res) => {
    const current = await member(req);
    if (!current) return res.json({ role: await signedIn(req) ? "owner" : "visitor", googleOnly: true });
    const { account, session } = current;
    res.json({ role: "member", googleOnly: true, sessionId: session.id,
      profile: { name: account.name, email: account.email, access: "approved" },
      session: { expiresAt: session.expiresAt, remembered: session.remembered } });
  }));
  installGoogleSignIn(router, {
    loginLimiter, route, read, verify,
    signedIn: async req => await signedIn(req) || await router.hasMember(req),
    async accept(req, res, claims, clientId) {
      const config = await read();
      if (config.clientId !== clientId) throw issue(403, "Google sign-in settings changed. Reload the page.");
      if (config.subject !== claims.sub) {
        const id = digest(JSON.stringify([clientId, claims.sub]));
        const cookie = "guest-" + id + "-" + randomBytes(32).toString("hex");
        const remembered = req.body.rememberDevice === true;
        await store.update("google-" + id, account => {
          const now = Date.now();
          account.chatId ||= randomUUID();
          account.clientId = clientId;
          account.email = claims.email;
          account.name = typeof claims.name === "string" ? claims.name.trim().slice(0, 100) : "";
          account.sessions = (account.sessions || []).filter(row => row.expiresAt > now).slice(0, 19);
          account.sessions.unshift({ key: digest(cookie), id: randomUUID(), remembered,
            expiresAt: now + auth.AUTH_MAX_AGE_MS });
        });
        auth.setSignInCookie(res, cookie, remembered);
        return res.json({ ok: true, role: "member" });
      }
      const cookie = "google-" + randomBytes(32).toString("hex");
      await store.update("owner", owner => {
        requireConfig(owner);
        if (owner.clientId !== clientId || owner.subject !== claims.sub) {
          throw issue(403, "This Google account does not have access to SIA.");
        }
        const now = Date.now();
        owner.sessions = owner.sessions.filter(row => row.expiresAt > now).slice(0, 19);
        owner.sessions.unshift({ key: digest(cookie), expiresAt: now + auth.AUTH_MAX_AGE_MS });
      });
      auth.setSignInCookie(res, cookie, req.body.rememberDevice);
      res.json({ ok: true, role: "owner" });
    },
  });
  installMemberChat(router, {
    store, route, chatLimiter, answer, running: new Map(),
    async approved(req) {
      const current = await member(req);
      if (!current || current.session.id !== req.get("X-SIA-Member-Session")) {
        throw issue(401, "Sign in to the same Google account again.");
      }
      return "member-" + current.account.chatId;
    },
  });
  router.logout = route(async (req, res) => {
    const token = memberToken(req);
    if (token && await member(req)) await store.update(token.record, account => {
      account.sessions = account.sessions.filter(row => row.key !== token.key && row.expiresAt > Date.now());
    });
    const key = keyFor(req);
    if (key) await store.update("owner", owner => {
      requireConfig(owner);
      owner.sessions = owner.sessions.filter(row => row.key !== key && row.expiresAt > Date.now());
    });
    auth.clearAuthCookie(res);
    res.json({ ok: true });
  });
  router.post("/logout", router.logout);
  // No password, support or administrative routes on the hosted service.
  router.use((_req, res) => res.status(401).json({ error: "This account operation is unavailable." }));
  return router;
}

module.exports = { createOwnerRouter };
