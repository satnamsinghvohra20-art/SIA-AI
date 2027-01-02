"use strict";

const { Router } = require("express");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const auth = require("../auth");
const { createAccountStore } = require("./store");
const { ownerMemoryId, withOwnerMemory } = require("./memoryIdentity");
const { installGoogleSignIn } = require("./google");
const { installMemberChat } = require("./router");
const { quickReply } = require("./quickReply");
const browserBridge = require("../deviceControl/browserBridge");
const { createSecurityAlerts } = require("../securityAlerts");

const issue = (accountStatus, message) => Object.assign(new Error(message), { accountStatus });
const digest = value => createHash("sha256").update(value).digest("hex");
function keyFor(req, guest = false) {
  const cookie = req.cookies?.[auth.AUTH_COOKIE];
  const pattern = guest ? /^guest-[a-f0-9]{64}$/ : /^google-[a-f0-9]{64}$/;
  return pattern.test(cookie || "") ? digest(cookie) : null;
}

function requireConfig(config) {
  if (!config || !config.clientId || typeof config.subject !== "string" || !config.subject ||
      !Array.isArray(config.sessions)) throw issue(503, "Owner sign-in is not configured.");
  return config;
}

function activeInvite(owner) {
  const invite = owner.invite;
  return invite?.subject && invite.subject !== owner.subject && invite.clientId === owner.clientId &&
    invite.chatId && Array.isArray(invite.sessions) ? invite : null;
}

function createOwnerRouter({ store = createAccountStore(), loginLimiter, verify, chatLimiter, answer }) {
  const router = Router();
  const ownerBrowserSessions = new Map();
  const securityAlerts = createSecurityAlerts({
    browserBridge,
    async getOwnerSessions() {
      const config = await read();
      const validKeys = new Set(config.sessions.filter(row => row.expiresAt > Date.now()).map(row => row.key));
      const invite = activeInvite(config);
      if (invite?.role === "owner") {
        for (const row of invite.sessions) if (row.role === "owner" && row.expiresAt > Date.now()) validKeys.add(row.key);
      }
      for (const [sessionId, key] of ownerBrowserSessions) if (!validKeys.has(key)) ownerBrowserSessions.delete(sessionId);
      return [...ownerBrowserSessions.keys()];
    },
  });
  const read = async () => requireConfig(await store.read("owner"));
  const route = handle => async (req, res, next) => {
    try { await handle(req, res, next); }
    catch (error) {
      res.status(error.accountStatus || 503).json({
        error: error.accountStatus ? error.message : "Could not check owner access. Try again shortly.",
      });
    }
  };
  // Only the identity behind a current, verified Google session owns memory.
  // Browser IDs remain per-device for routing commands to paired companions.
  const ownerSubject = async req => {
    const key = keyFor(req);
    if (!key) return null;
    const owner = await read();
    const current = row => row.key === key && row.expiresAt > Date.now();
    if (owner.sessions.some(current)) return owner.subject;
    const invite = activeInvite(owner);
    // A previous chat-only login cannot become an owner session. A fresh
    // verified Google login must have issued this cookie for this role.
    if (invite?.role === "owner" && invite.sessions.some(row =>
      current(row) && row.role === "owner" && row.subject === invite.subject && row.email === invite.email)) {
      return invite.subject;
    }
    return null;
  };
  const signedIn = async req => Boolean(await ownerSubject(req));
  router.signedIn = signedIn;
  // Only a private, preconfigured invitation can issue a guest cookie.
  // A guest session never satisfies signedIn, including on device routes.
  async function invited(req) {
    const key = keyFor(req, true);
    if (!key) return null;
    const invite = activeInvite(await read());
    if (!invite || invite.role === "owner") return null;
    const session = invite.sessions.find(row => row.key === key && row.expiresAt > Date.now());
    return session ? { invite, session } : null;
  }
  router.hasInvite = async req => Boolean(await invited(req));
  router.requireOwner = route(async (req, res, next) => {
    const subject = await ownerSubject(req);
    if (!subject) return res.status(401).json({ error: "Google sign-in required.", authRequired: true });
    if (req.sessionId) {
      ownerBrowserSessions.delete(req.sessionId);
      ownerBrowserSessions.set(req.sessionId, keyFor(req));
      while (ownerBrowserSessions.size > 100) ownerBrowserSessions.delete(ownerBrowserSessions.values().next().value);
    }
    req.memoryId = ownerMemoryId(subject);
    return withOwnerMemory(req.memoryId, next);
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
    const current = await invited(req);
    if (current) {
      const {invite, session} = current;
      return res.json({ role: "member", googleOnly: true, sessionId: session.id,
        profile: { email: invite.email, name: invite.name, access: "approved" },
        session: { expiresAt: session.expiresAt, remembered: session.remembered } });
    }
    res.json({ role: await signedIn(req) ? "owner" : "visitor", googleOnly: true });
  }));
  installGoogleSignIn(router, {
    loginLimiter, route, read, verify,
    signedIn: async req => await signedIn(req) || await router.hasInvite(req),
    onRejected: (req, error) => securityAlerts.failedSignIn(req, error),
    onAccepted: (req, claims) => req.siaSignInRole === "owner"
      ? securityAlerts.successfulSignIn(req, claims?.email)
      : undefined,
    async accept(req, res, claims, clientId) {
      const config = await read();
      if (config.clientId !== clientId) throw issue(403, "Google sign-in settings changed. Reload the page.");
      if (config.subject !== claims.sub) {
        const email = claims.email.toLowerCase();
        const ownerAccess = config.invite?.role === "owner";
        const allowed = owner => owner.clientId === clientId && owner.subject !== claims.sub &&
          owner.invite?.clientId === clientId && owner.invite.email === email &&
          owner.invite.role === config.invite.role &&
          (owner.invite.subject === null || owner.invite.subject === claims.sub);
        if (!allowed(config)) throw issue(403, "This Google account does not have access to SIA.");
        const cookie = (ownerAccess ? "google-" : "guest-") + randomBytes(32).toString("hex");
        const remembered = req.body.rememberDevice === true;
        await store.update("owner", owner => {
          requireConfig(owner);
          // Recheck during the write so two sign-ins cannot bind different
          // Google subjects to an unclaimed invitation.
          if (!allowed(owner) || owner.invite.chatId !== config.invite.chatId) {
            throw issue(403, "This Google account does not have access to SIA.");
          }
          const invite = owner.invite;
          invite.subject = claims.sub;
          invite.name = typeof claims.name === "string" ? claims.name.trim().slice(0, 100) : "";
          const now = Date.now();
          invite.sessions = invite.sessions.filter(row => row.expiresAt > now).slice(0, 19);
          invite.sessions.unshift({ key: digest(cookie), id: randomUUID(), remembered, expiresAt: now + auth.AUTH_MAX_AGE_MS,
            ...(ownerAccess ? { role: "owner", subject: claims.sub, email } : {}) });
        });
        auth.setSignInCookie(res, cookie, remembered);
        req.siaSignInRole = ownerAccess ? "owner" : "member";
        return res.json({ ok: true, role: req.siaSignInRole });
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
      req.siaSignInRole = "owner";
      res.json({ ok: true, role: "owner" });
    },
  });
  installMemberChat(router, {
    store, route, chatLimiter, answer, quickReply, running: new Map(),
    async approved(req) {
      const current = await invited(req);
      if (!current || current.session.id !== req.get("X-SIA-Member-Session")) {
        throw issue(401, "Sign in to the same Google account again.");
      }
      return "member-" + current.invite.chatId;
    },
  });
  router.logout = route(async (req, res) => {
    const key = keyFor(req);
    const guest = keyFor(req, true);
    if (key || guest) await store.update("owner", owner => {
      requireConfig(owner);
      const keep = row => row.key !== (key || guest) && row.expiresAt > Date.now();
      if (key) owner.sessions = owner.sessions.filter(keep);
      if (owner.invite) owner.invite.sessions = owner.invite.sessions.filter(keep);
    });
    if (req.sessionId) ownerBrowserSessions.delete(req.sessionId);
    auth.clearAuthCookie(res);
    res.json({ ok: true });
  });
  router.post("/logout", router.logout);
  // No password, support or administrative routes on the hosted service.
  router.use((_req, res) => res.status(401).json({ error: "This account operation is unavailable." }));
  return router;
}

module.exports = { createOwnerRouter };
