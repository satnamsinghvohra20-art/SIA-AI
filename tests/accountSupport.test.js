const test = require("node:test");
const assert = require("node:assert/strict");
const support = require("../server/accounts/support");

function setup() {
  const session = { id: "member-login", expiresAt: 5_000_000 };
  const account = { id: "demo", access: "approved", sessions: [session] };
  return { account, session };
}
const body = { approved: true, topic: "connection", latencyMs: 135, previousId: null };

test("support shares only one approved sample and rejects replays, even after cancellation", () => {
  const member = setup();
  for (const patch of [{ approved: "true" }, { approved: false }, { latencyMs: -1 }, { topic: "unknown" }, { content: "private" }]) {
    assert.throws(() => support.request(member, { ...body, ...patch }, 500), { accountStatus: 400 });
  }
  support.request(member, body, 500);
  const [first] = support.history(member.account, 600);
  assert.equal(first.status, "waiting");
  assert.equal(first.latencyMs, 135);
  assert.ok(!("sessionId" in first));
  assert.throws(() => support.request(member, body, 700), { accountStatus: 409 });
  support.change(member.account, first.id, "acknowledge", 701);
  assert.equal(support.history(member.account, 702)[0].status, "acknowledged");
  support.change(member.account, first.id, "cancel", 800);
  assert.throws(() => support.request(member, body, 900), { accountStatus: 409 });
  assert.equal(member.account.support[0].latencyMs, undefined);
  assert.throws(() => support.change(member.account, first.id, "acknowledge", 910), { accountStatus: 409 });
  support.request(member, { ...body, previousId: first.id }, 920);
  support.change(member.account, first.id, "cancel", 930);
  assert.equal(support.history(member.account, 940)[0].status, "waiting");
});

test("support ends at ten minutes or sign-in expiry and hides the expired sample", () => {
  for (const cap of [800, 5_000_000]) {
    const member = setup();
    member.session.expiresAt = cap;
    support.request(member, body, 500);
    const end = Math.min(cap, 500 + 10 * 60_000);
    assert.equal(support.history(member.account, end - 1)[0].status, "waiting");
    const [record] = support.history(member.account, end);
    assert.equal(record.endedAt, end);
    assert.equal(record.status, "expired");
    assert.ok(!("latencyMs" in record));
  }
});

test("support history is bounded and sign-in revocation ends support", () => {
  const member = setup();
  let previousId = null;
  for (let i = 1; i <= 12; i++) {
    support.request(member, { ...body, previousId }, i * 10);
    previousId = member.account.support[0].id;
    if (i < 12) support.change(member.account, previousId, "close", i * 10 + 1);
  }
  member.session.endedAt = 122;
  const rows = support.history(member.account, 125);
  assert.equal(rows.length, 10);
  assert.equal(rows[0].status, "signed-out");
  assert.equal(rows[0].endedAt, 122);
  assert.ok(rows.every(row => !("latencyMs" in row)));
});
