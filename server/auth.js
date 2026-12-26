const crypto = require("crypto");

const AUTH_COOKIE = "sia_auth";
const AUTH_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

/**
 * Whether auth is actually enforced. If SIA_PASSWORD isn't set, Sia runs
 * open (fine for local-only dev on your own machine) but logs a loud
 * warning on boot — see index.js. The moment you deploy this somewhere
 * reachable by anyone else, set SIA_PASSWORD.
 */
function authEnabled() {
  return Boolean(process.env.SIA_PASSWORD);
}

function getSecret() {
  // Falls back to a derived-from-password secret if SESSION_SECRET isn't
  // set, so auth still works with zero extra config — but a dedicated
  // SESSION_SECRET is stronger since it's independent of the password.
  return process.env.SESSION_SECRET || `sia-fallback-${process.env.SIA_PASSWORD || ""}`;
}

// All authenticated sessions on this single-owner SIA instance share a
// stable principal. This lets an explicitly paired desktop companion serve
// the owner's other browser sessions without exposing its credential.
function getOwnerId() {
  if (!authEnabled()) return null;
  return crypto.createHmac("sha256", getSecret()).update("sia-desktop-owner-v1").digest("hex");
}

function sign(value) {
  return crypto.createHmac("sha256", getSecret()).update(value).digest("hex");
}

/**
 * Constant-time compare — avoids leaking password/token correctness via
 * response-time differences (a real, if minor, timing side-channel).
 */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function ownerSession(req) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!authEnabled() || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  // Older cookies signed the timestamp alone. Do not infer a user choice.
  const match = /^(?:(remember|session):)?(\d{1,16})$/.exec(payload);
  if (!match || !safeEqual(signature, sign(payload))) return null;
  const issuedAt = Number(match[2]);
  const expiresAt = issuedAt + AUTH_MAX_AGE_MS;
  const now = Date.now();
  if (now < issuedAt || now >= expiresAt) return null;
  return { remembered: match[1] ? match[1] === "remember" : null, expiresAt };
}

function checkPassword(candidate) {
  if (!authEnabled()) return true;
  if (typeof candidate !== "string" || candidate.length === 0) return false;
  return safeEqual(candidate, process.env.SIA_PASSWORD);
}

function setSignInCookie(res, value, rememberDevice) {
  res.cookie(AUTH_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(rememberDevice === true ? { maxAge: AUTH_MAX_AGE_MS } : {}),
    secure: process.env.NODE_ENV === "production",
  });
}

function issueAuthCookie(res, rememberDevice) {
  const payload = (rememberDevice === true ? "remember:" : "session:") + Date.now();
  setSignInCookie(res, payload + "." + sign(payload), rememberDevice);
}

function clearAuthCookie(res) {
  res.clearCookie(AUTH_COOKIE);
}

function isOwner(req) {
  return Boolean(ownerSession(req));
}

/**
 * Middleware for API routes. Skips enforcement entirely if SIA_PASSWORD
 * isn't set (local dev). Otherwise requires a valid signed cookie.
 */
function requireAuth(req, res, next) {
  if (!authEnabled()) return next();

  if (isOwner(req)) return next();

  return res.status(401).json({ error: "Not authenticated", authRequired: true });
}

module.exports = {
  AUTH_COOKIE,
  AUTH_MAX_AGE_MS,
  ownerSession,
  setSignInCookie,
  authEnabled,
  isOwner,
  getOwnerId,
  checkPassword,
  issueAuthCookie,
  clearAuthCookie,
  requireAuth,
};
