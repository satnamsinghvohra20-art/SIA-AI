const { createHmac } = require("node:crypto");
const { neon } = require("@neondatabase/serverless");

/**
 * Shared express-rate-limit store for sensitive low-volume endpoints.
 * Client keys are HMACed before they leave the process.
 */
function createNeonRateLimitStore({
  connectionString = () => process.env.NEON_DATABASE_URL || process.env.DATABASE_URL,
  secret = () => process.env.SESSION_SECRET || process.env.SIA_PASSWORD,
  createClient = neon,
} = {}) {
  let sql = null;
  let ready = null;
  let windowMs = 15 * 60 * 1000;
  let increments = 0;

  function keyHash(key) {
    const secretValue = typeof secret === "function" ? secret() : secret;
    if (!secretValue) throw new Error("A secret is required for the shared login rate-limit store.");
    return createHmac("sha256", secretValue).update(String(key)).digest("hex");
  }

  async function initialize() {
    if (ready) return ready;
    const connection = typeof connectionString === "function" ? connectionString() : connectionString;
    if (!connection) throw new Error("A database connection is required for the shared login rate-limit store.");
    ready = (async () => {
      sql = createClient(connection);
      await sql.query(`CREATE TABLE IF NOT EXISTS sia_login_rate_limits (
        key_hash CHAR(64) PRIMARY KEY,
        hit_count INTEGER NOT NULL CHECK (hit_count >= 0),
        reset_at TIMESTAMPTZ NOT NULL
      )`);
      await sql.query("CREATE INDEX IF NOT EXISTS sia_login_rate_limits_reset_at_idx ON sia_login_rate_limits (reset_at)");
    })().catch((error) => {
      ready = null;
      sql = null;
      throw error;
    });
    return ready;
  }

  async function get(key) {
    await initialize();
    const rows = await sql.query(
      "SELECT hit_count, reset_at FROM sia_login_rate_limits WHERE key_hash = $1 AND reset_at > NOW()",
      [keyHash(key)],
    );
    if (!rows.length) return undefined;
    return { totalHits: Number(rows[0].hit_count), resetTime: new Date(rows[0].reset_at) };
  }

  return {
    localKeys: false,
    init(options) {
      windowMs = options.windowMs;
    },
    async increment(key) {
      await initialize();
      const resetAfter = `${windowMs} milliseconds`;
      const rows = await sql.query(`
        INSERT INTO sia_login_rate_limits (key_hash, hit_count, reset_at)
        VALUES ($1, 1, NOW() + $2::interval)
        ON CONFLICT (key_hash) DO UPDATE
          SET hit_count = CASE
                WHEN sia_login_rate_limits.reset_at <= NOW() THEN 1
                ELSE sia_login_rate_limits.hit_count + 1
              END,
              reset_at = CASE
                WHEN sia_login_rate_limits.reset_at <= NOW() THEN NOW() + $2::interval
                ELSE sia_login_rate_limits.reset_at
              END
        RETURNING hit_count, reset_at
      `, [keyHash(key), resetAfter]);
      increments += 1;
      if (increments % 100 === 0) {
        // Login is low volume; occasional cleanup bounds stale key retention.
        await sql.query("DELETE FROM sia_login_rate_limits WHERE reset_at < NOW() - INTERVAL '1 day'");
      }
      return { totalHits: Number(rows[0].hit_count), resetTime: new Date(rows[0].reset_at) };
    },
    async decrement(key) {
      await initialize();
      await sql.query(
        "UPDATE sia_login_rate_limits SET hit_count = GREATEST(0, hit_count - 1) WHERE key_hash = $1",
        [keyHash(key)],
      );
    },
    async resetKey(key) {
      await initialize();
      await sql.query("DELETE FROM sia_login_rate_limits WHERE key_hash = $1", [keyHash(key)]);
    },
    get,
  };
}

module.exports = { createNeonRateLimitStore };
