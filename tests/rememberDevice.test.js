const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("../server/auth");

test("remembering is optional, scoped to browser sign-in and cannot extend an owner's session beyond 30 days", t => {
  const password = process.env.SIA_PASSWORD;
  t.after(() => {
    if (password === undefined) delete process.env.SIA_PASSWORD;
    else process.env.SIA_PASSWORD = password;
  });
  process.env.SIA_PASSWORD = "isolated-session-test";
  const now = 1_750_000_000_000;
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  const lifetime = 30 * 86400 * 1000;
  const sessions = [];
  for (const choice of [undefined, false, "true", 1, true]) {
    const req = { cookies: {} };
    auth.issueAuthCookie({
      cookie(name, value, options) {
        assert.equal(options.maxAge, choice === true ? lifetime : undefined);
        assert.equal(options.httpOnly, true);
        req.cookies[name] = value;
      },
    }, choice);
    assert.deepEqual(auth.ownerSession(req), { remembered: choice === true, expiresAt: now + lifetime });
    sessions.push(req);
  }
  clock = now + lifetime - 1;
  assert.ok(sessions.every(auth.isOwner));
  clock++;
  assert.ok(sessions.every(req => !auth.isOwner(req)));
});
