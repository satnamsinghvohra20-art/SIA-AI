const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { neon } = require("@neondatabase/serverless");
const { resolveDataDirectory } = require("../dataDirectory");

// The owner directory and each member's chats use separate records. They are
// never part of the owner's conversation files or downloadable memory backup.
function createAccountStore({
  directory = path.join(resolveDataDirectory(), "accounts"),
  connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL,
  createClient = neon,
} = {}) {
  const writes = new Map();
  let ready;
  async function database() {
    if (!ready) {
      const sql = createClient(connectionString);
      ready = sql.query("CREATE TABLE IF NOT EXISTS sia_accounts (record_key TEXT PRIMARY KEY, state TEXT NOT NULL, version BIGINT NOT NULL DEFAULT 1)")
        .then(() => sql).catch(error => { ready = null; throw error; });
    }
    return ready;
  }

  function filename(key) {
    if (!/^(owner|directory|google-[a-f0-9]{64}|member-[0-9a-f-]{36})$/.test(key)) throw new Error("Invalid account record.");
    return path.join(directory, key + ".json");
  }

  async function load(key) {
    const file = filename(key);
    if (connectionString) {
      const sql = await database();
      const [row] = await sql.query("SELECT state, version FROM sia_accounts WHERE record_key = $1", [key]);
      if (row) return { data: JSON.parse(row.state), version: row.version };
    } else {
      try { return { data: JSON.parse(await fs.readFile(file, "utf8")) }; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    if (key === "owner") return { data: {}, version: null };
    return { data: key === "directory" ? { clientId: "", accounts: [] } : { chats: [] }, version: null };
  }

  async function save(key, data, version) {
    const encoded = JSON.stringify(data);
    if (connectionString) {
      const sql = await database();
      const rows = version === null
        ? await sql.query("INSERT INTO sia_accounts (record_key, state) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING version", [key, encoded])
        : await sql.query("UPDATE sia_accounts SET state = $2, version = version + 1 WHERE record_key = $1 AND version = $3 RETURNING version", [key, encoded, version]);
      return rows.length === 1;
    }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const file = filename(key);
    const temp = file + "." + randomUUID();
    try {
      await fs.writeFile(temp, encoded, { flag: "wx", mode: 0o600 });
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
    return true;
  }

  // Serialize writes locally and retry concurrent revisions across deployments.
  // The mutation must be synchronous and must not issue external requests.
  function update(key, mutate) {
    const prior = writes.get(key) || Promise.resolve();
    const job = prior.catch(() => {}).then(async () => {
      for (let i = 0; i < 5; i++) {
        const { data, version } = await load(key);
        const result = mutate(data);
        if (await save(key, data, version)) return result;
      }
      throw new Error("Account storage is busy.");
    });
    writes.set(key, job);
    return job.finally(() => { if (writes.get(key) === job) writes.delete(key); });
  }

  return { read: async key => (await load(key)).data, update };
}

module.exports = { createAccountStore };
