// Only loaded by isolated test processes. Never contact a real account or model.
const { OAuth2Client } = require("google-auth-library");
OAuth2Client.prototype.verifyIdToken = async ({ idToken, audience }) => {
  const [fixture, nonce, subject, variant] = idToken.split("|");
  if (fixture !== "test-identity" || !subject || !nonce || !audience) throw new Error("Unknown test identity");
  return { getPayload: () => ({
    nonce, iss: "https://accounts.google.com", exp: Math.floor(Date.now() / 1000) + 300,
    aud: variant === "wrong-client" ? "different" : audience, sub: subject,
    email: (variant === "changed-subject" ? "invited" : subject) + "@example.test",
    email_verified: variant !== "unverified", name: "Member " + subject,
  }) };
};
require("../../server/openrouterClient").callOpenRouter = async options => {
  if (!options.strictModel || options.model !== "openrouter/free" || options.tools) throw new Error("Expected free text chat only");
  if (options.messages.at(-1).content === "Unreachable") throw new Error("Simulated unavailable provider");
  if (options.messages.at(-1).content === "Out of requests") throw Object.assign(new Error("Quota test"), {code:"FREE_DAILY_QUOTA_EXHAUSTED"});
  if (options.messages.at(-1).content === "Slow member reply") await new Promise(resolve => setTimeout(resolve, 1800));
  return "Fixture reply to " + options.messages.at(-1).content;
};
