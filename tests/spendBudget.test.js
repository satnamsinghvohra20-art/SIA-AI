const test = require("node:test");
const assert = require("node:assert/strict");
const { createSpendBudget, parseDailyLimit } = require("../server/spendBudget");

function fakeNeon() {
  let row = null;
  const sql = async (statement, params = []) => {
    if (/^\s*CREATE TABLE/i.test(statement)) return [];
    if (/^\s*INSERT INTO sia_daily_spend/i.test(statement)) {
      const [day, limit] = params;
      if (!row) row = { day, limit: Number(limit), spent: 0, reserved: Number(limit) };
      else if (row.reserved === 0 && row.spent < Number(limit)) {
        row.limit = Number(limit);
        row.reserved = Math.max(0, Number(limit) - row.spent);
      } else return [];
      return [{ usage_day: row.day, spent_usd: String(row.spent), reserved_usd: String(row.reserved), limit_usd: String(row.limit) }];
    }
    if (/^\s*SELECT spent_usd/i.test(statement)) {
      return row && row.day === params[0]
        ? [{ spent_usd: String(row.spent), reserved_usd: String(row.reserved), limit_usd: String(row.limit) }]
        : [];
    }
    if (/^\s*UPDATE sia_daily_spend/i.test(statement)) {
      const [day, reserved, amount] = params;
      if (!row || row.day !== day || row.reserved !== Number(reserved)) return [];
      row.reserved = 0;
      if (params.length === 3) row.spent += Number(amount);
      return [{ spent_usd: String(row.spent), limit_usd: String(row.limit), usage_day: row.day }];
    }
    throw new Error(`Unhandled SQL in fake Neon client: ${statement}`);
  };
  sql.query = sql;
  return sql;
}

test("daily spend budget allows only one live reservation and settles reported provider cost", async () => {
  const databaseClient = fakeNeon();
  const budget = createSpendBudget({
    connectionString: "postgres://test",
    createClient: () => databaseClient,
    now: () => new Date("2026-12-13T12:00:00.000Z"),
  });
  const reservation = await budget.reserve(0.25);
  assert.equal(reservation.amountUsd, 0.25);
  await assert.rejects(budget.reserve(0.25), /already using today's reserved spend/i);
  const settled = await budget.settle(reservation, 0.012345);
  assert.equal(settled.spentUsd, 0.012345);
  const status = await budget.getStatus(0.25);
  assert.equal(status.reservedUsd, 0);
  assert.ok(Math.abs(status.remainingUsd - 0.237655) < 1e-9);
  const nextReservation = await budget.reserve(0.25);
  assert.ok(Math.abs(nextReservation.amountUsd - 0.237655) < 1e-9, "the next request can reserve only the unspent balance");
});

test("daily spend budget holds reservation when provider omits cost", async () => {
  const budget = createSpendBudget({
    connectionString: "postgres://test",
    createClient: () => fakeNeon(),
    now: () => new Date("2026-12-13T12:00:00.000Z"),
  });
  const reservation = await budget.reserve(0.25);
  const result = await budget.settle(reservation, null);
  assert.equal(result.heldUntilUtcDayEnd, true);
  const status = await budget.getStatus(0.25);
  assert.equal(status.reservedUsd, 0.25);
  assert.equal(status.remainingUsd, 0);
});

test("daily spend budget can release a reservation after a definitive provider rejection", async () => {
  const budget = createSpendBudget({
    connectionString: "postgres://test",
    createClient: () => fakeNeon(),
    now: () => new Date("2026-12-13T12:00:00.000Z"),
  });
  const reservation = await budget.reserve(0.25);
  assert.equal(await budget.release(reservation), true);
  const status = await budget.getStatus(0.25);
  assert.equal(status.spentUsd, 0);
  assert.equal(status.reservedUsd, 0);
  assert.equal(status.remainingUsd, 0.25);
  assert.equal((await budget.reserve(0.25)).amountUsd, 0.25);
});

test("paid budget fails closed without Neon and limit parser rejects invalid configuration", async () => {
  const budget = createSpendBudget({ connectionString: "", createClient: () => { throw new Error("must not connect"); } });
  await assert.rejects(budget.reserve(0.25), /require a configured Neon database/i);
  assert.equal(parseDailyLimit("0"), 0);
  assert.throws(() => parseDailyLimit("-1"), /must be a number/i);
});
