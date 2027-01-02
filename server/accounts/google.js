"use strict";

const { randomBytes } = require("node:crypto");
const { OAuth2Client } = require("google-auth-library");
const google = new OAuth2Client();
const CHALLENGE_MS = 10 * 60 * 1000;
const COOKIE = "sia_google_challenge";
const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/" };
const issue = (status, message) => Object.assign(new Error(message), { accountStatus: status });

async function verifyGoogle(credential, clientId) {
  const ticket = await google.verifyIdToken({ idToken: credential, audience: clientId });
  return ticket.getPayload();
}

function notify(callback, ...args) {
  if (typeof callback !== "function") return;
  try { Promise.resolve(callback(...args)).catch(() => {}); } catch {}
}

function installGoogleSignIn(router, { loginLimiter, route, read, verify = verifyGoogle, signedIn, accept, onRejected, onAccepted }) {
  const challenges = new Map();
  router.post("/challenge", loginLimiter, route(async (req, res) => {
    if (await signedIn(req)) throw issue(409, "Sign out before switching accounts.");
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
    res.cookie(COOKIE, binding, { ...cookieOptions, maxAge: CHALLENGE_MS });
    res.json({ clientId, nonce, ...(autoApprove === undefined ? {} : { autoApprove }) });
  }));

  router.post("/google", loginLimiter, route(async (req, res) => {
    try {
      if (await signedIn(req)) throw issue(409, "Sign out before switching accounts.");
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

      res.clearCookie(COOKIE, cookieOptions);
      await accept(req, res, claims, challenge.clientId);
      notify(onAccepted, req, claims);
    } catch (error) {
      notify(onRejected, req, error);
      throw error;
    }
  }));
}

module.exports = { installGoogleSignIn, verifyGoogle };
