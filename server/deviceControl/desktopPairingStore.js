const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { neon } = require("@neondatabase/serverless");
const { resolveDataDirectory } = require("../dataDirectory");

// SIA has one desktop slot for its signed-in owner. Save only a public pairing
// identifier, separate from chat backups. Never save the command, PC name or
// reconnect credential here. A missing row is the pre-switch legacy pairing.
function createDesktopPairingStore({
  directory = resolveDataDirectory(),
  connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL,
  createClient = neon,
} = {}) {
  const file = path.join(directory, "device", "paired", "active-desktop");
  let ready;
  async function database() {
    if (!ready) {
      const sql = createClient(connectionString);
      ready = sql.query("CREATE TABLE IF NOT EXISTS sia_desktop_pairing (slot INTEGER PRIMARY KEY CHECK (slot = 1), pairing_id UUID NOT NULL)")
        .then(() => sql)
        .catch(error => { ready = null; throw error; });
    }
    return ready;
  }

  function validate(id) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new Error("Invalid active desktop pairing.");
    }
    return id;
  }

  return {
    async read() {
      if (connectionString) {
        const sql = await database();
        const rows = await sql.query("SELECT pairing_id FROM sia_desktop_pairing WHERE slot = 1");
        return rows.length ? validate(rows[0].pairing_id) : null;
      }
      try { return validate(await fs.readFile(file, "utf8")); }
      catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async save(id) {
      validate(id);
      if (connectionString) {
        const sql = await database();
        await sql.query("INSERT INTO sia_desktop_pairing (slot, pairing_id) VALUES (1, $1) ON CONFLICT (slot) DO UPDATE SET pairing_id = EXCLUDED.pairing_id", [id]);
        return;
      }
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temp = file + "." + randomUUID();
      try {
        await fs.writeFile(temp, id, { mode: 0o600, flag: "wx" });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
    },
  };
}

module.exports = { createDesktopPairingStore };
