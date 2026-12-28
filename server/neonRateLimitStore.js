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
  tableName = "sia_login_rate_limits",
  namespace = "",
} = {}) {
  if (typeof tableName !== "string" || !/^[a-z][a-z0-9_]{0,39}$/.test(tableName)) {
    throw new TypeError("Invalid Neon rate-limit table name.");
  }
  if (typeof namespace !== "string" || namespace.length > 64 || !/^[a-z0-9_-]*$/i.test(namespace)) {
    throw new TypeError("Invalid Neon rate-limit namespace.");
  }
  let sql = null;
  let ready = null;
  let windowMs = 15 * 60 * 1000;
  let increments = 0;

  function keyHash(key) {
    const secretValue = typeof secret === "function" ? secret() : secret;
    if (!secretValue) throw new Error("A secret is required for the shared rate-limit store.");
    return createHmac("sha256", secretValue).update(namespace ? `${namespace}\0${String(key)}` : String(key)).digest("hex");
  }

  async function initialize() {
    if (ready) return ready;
    const connection = typeof connectionString === "function" ? connectionString() : connectionString;
    if (!connection) throw new Error("A database connection is required for the shared rate-limit store.");
    ready = (async () => {
      sql = createClient(connection);
      await sql.query(`CREATE TABLE IF NOT EXISTS ${tableName} (
        key_hash CHAR(64) PRIMARY KEY,
        hit_count INTEGER NOT NULL CHECK (hit_count >= 0),
        reset_at TIMESTAMPTZ NOT NULL
      )`);
      await sql.query(`CREATE INDEX IF NOT EXISTS ${tableName}_reset_at_idx ON ${tableName} (reset_at)`);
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
      `SELECT hit_count, reset_at FROM ${tableName} WHERE key_hash = $1 AND reset_at > NOW()`,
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
        INSERT INTO ${tableName} (key_hash, hit_count, reset_at)
        VALUES ($1, 1, NOW() + $2::interval)
        ON CONFLICT (key_hash) DO UPDATE
          SET hit_count = CASE
                WHEN ${tableName}.reset_at <= NOW() THEN 1
                ELSE ${tableName}.hit_count + 1
              END,
              reset_at = CASE
                WHEN ${tableName}.reset_at <= NOW() THEN NOW() + $2::interval
                ELSE ${tableName}.reset_at
              END
        RETURNING hit_count, reset_at
      `, [keyHash(key), resetAfter]);
      increments += 1;
      if (increments % 100 === 0) {
        // Login is low volume; occasional cleanup bounds stale key retention.
        await sql.query(`DELETE FROM ${tableName} WHERE reset_at < NOW() - INTERVAL '1 day'`);
      }
      return { totalHits: Number(rows[0].hit_count), resetTime: new Date(rows[0].reset_at) };
    },
    async decrement(key) {
      await initialize();
      await sql.query(
        `UPDATE ${tableName} SET hit_count = GREATEST(0, hit_count - 1) WHERE key_hash = $1`,
        [keyHash(key)],
      );
    },
    async resetKey(key) {
      await initialize();
      await sql.query(`DELETE FROM ${tableName} WHERE key_hash = $1`, [keyHash(key)]);
    },
    get,
  };
}

module.exports = { createNeonRateLimitStore };
