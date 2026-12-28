const { neon } = require("@neondatabase/serverless");

const DEFAULT_DAILY_LIMIT_USD = 0.25;

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function parseDailyLimit(value = process.env.SIA_DAILY_SPEND_LIMIT_USD) {
  if (value === undefined || String(value).trim() === "") return DEFAULT_DAILY_LIMIT_USD;
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit < 0 || limit > 1000) {
    throw new Error("SIA_DAILY_SPEND_LIMIT_USD must be a number from 0 to 1000 USD.");
  }
  return Number(limit.toFixed(9));
}

function createSpendBudget({
  connectionString = () => process.env.NEON_DATABASE_URL || process.env.DATABASE_URL,
  createClient = neon,
  now = () => new Date(),
} = {}) {
  let sql = null;
  let ready = null;

  async function initialize() {
    if (ready) return ready;
    const connection = typeof connectionString === "function" ? connectionString() : connectionString;
    if (!connection) throw new Error("Paid model requests require a configured Neon database for the daily spend cap.");
    ready = (async () => {
      sql = createClient(connection);
      await sql.query(`CREATE TABLE IF NOT EXISTS sia_daily_spend (
        usage_day DATE PRIMARY KEY,
        limit_usd NUMERIC(18, 9) NOT NULL,
        spent_usd NUMERIC(18, 9) NOT NULL DEFAULT 0,
        reserved_usd NUMERIC(18, 9) NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
    })().catch((error) => {
      ready = null;
      sql = null;
      throw error;
    });
    return ready;
  }

  async function reserve(limitUsd = parseDailyLimit()) {
    if (limitUsd <= 0) throw new Error("The daily OpenRouter spend limit is set to $0; paid model requests are disabled.");
    await initialize();
    const day = utcDay(now());
    const rows = await sql.query(`
      INSERT INTO sia_daily_spend (usage_day, limit_usd, spent_usd, reserved_usd, updated_at)
      VALUES ($1::date, $2::numeric, 0, $2::numeric, NOW())
      ON CONFLICT (usage_day) DO UPDATE
        SET limit_usd = EXCLUDED.limit_usd,
            reserved_usd = GREATEST(0, EXCLUDED.limit_usd - sia_daily_spend.spent_usd),
            updated_at = NOW()
        WHERE sia_daily_spend.reserved_usd = 0
          AND sia_daily_spend.spent_usd < EXCLUDED.limit_usd
      RETURNING usage_day::text, spent_usd::text, reserved_usd::text, limit_usd::text
    `, [day, limitUsd]);

    if (!rows.length) {
      const status = await getStatus(limitUsd);
      if (status.spentUsd >= limitUsd) {
        throw new Error(`SIA's daily OpenRouter spend limit of $${limitUsd.toFixed(2)} has been reached.`);
      }
      throw new Error("A paid model request is already using today's reserved spend allowance. Wait for it to finish before retrying.");
    }
    return {
      day,
      amountUsd: Number(rows[0].reserved_usd),
      limitUsd,
      spentBeforeUsd: Number(rows[0].spent_usd),
    };
  }

  async function settle(reservation, costUsd) {
    if (!reservation || !Number.isFinite(reservation.amountUsd)) return { settled: false };
    // If OpenRouter omitted cost, retain the reservation through UTC midnight:
    // releasing it could let another request overspend an unreported charge.
    if (costUsd === null || costUsd === undefined || !Number.isFinite(Number(costUsd)) || Number(costUsd) < 0) {
      return { settled: false, heldUntilUtcDayEnd: true };
    }
    await initialize();
    const actual = Number(Number(costUsd).toFixed(9));
    const rows = await sql.query(`
      UPDATE sia_daily_spend
      SET spent_usd = spent_usd + $3::numeric,
          reserved_usd = 0,
          updated_at = NOW()
      WHERE usage_day = $1::date AND reserved_usd = $2::numeric
      RETURNING spent_usd::text, limit_usd::text
    `, [reservation.day, reservation.amountUsd, actual]);
    if (!rows.length) throw new Error("The daily spend reservation could not be settled; paid routing is paused for safety.");
    const spentUsd = Number(rows[0].spent_usd);
    const limitUsd = Number(rows[0].limit_usd);
    return { settled: true, spentUsd, limitUsd, overLimit: spentUsd > limitUsd };
  }

  async function release(reservation) {
    if (!reservation || !Number.isFinite(reservation.amountUsd)) return false;
    await initialize();
    const rows = await sql.query(`
      UPDATE sia_daily_spend
      SET reserved_usd = 0, updated_at = NOW()
      WHERE usage_day = $1::date AND reserved_usd = $2::numeric
      RETURNING usage_day
    `, [reservation.day, reservation.amountUsd]);
    return rows.length > 0;
  }

  async function getStatus(limitUsd = parseDailyLimit()) {
    const day = utcDay(now());
    const connection = typeof connectionString === "function" ? connectionString() : connectionString;
    if (!connection) {
      return { day, configured: false, limitUsd, spentUsd: null, reservedUsd: null, remainingUsd: null };
    }
    await initialize();
    const rows = await sql.query(`
      SELECT spent_usd::text, reserved_usd::text, limit_usd::text
      FROM sia_daily_spend WHERE usage_day = $1::date
    `, [day]);
    if (!rows.length) return { day, configured: true, limitUsd, spentUsd: 0, reservedUsd: 0, remainingUsd: limitUsd };
    const spentUsd = Number(rows[0].spent_usd);
    const reservedUsd = Number(rows[0].reserved_usd);
    const storedLimit = Number(rows[0].limit_usd);
    return {
      day,
      configured: true,
      limitUsd: Math.min(limitUsd, storedLimit),
      spentUsd,
      reservedUsd,
      remainingUsd: Math.max(0, Math.min(limitUsd, storedLimit) - spentUsd - reservedUsd),
    };
  }

  return { initialize, reserve, settle, release, getStatus };
}

module.exports = { createSpendBudget, parseDailyLimit, utcDay, DEFAULT_DAILY_LIMIT_USD };
