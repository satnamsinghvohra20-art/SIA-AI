require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { neon } = require("@neondatabase/serverless");
const { toMemoryRecords } = require("../server/memoryImport");

async function main() {
  const backupPath = process.argv[2];
  const connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!backupPath) throw new Error("Usage: node scripts/importNeonMemoryBackup.js <private-backup.json>");
  if (!connectionString) throw new Error("Set NEON_DATABASE_URL before importing the private memory backup.");
  const backup = JSON.parse(fs.readFileSync(path.resolve(backupPath), "utf8"));
  const records = toMemoryRecords(backup);
  const sql = neon(connectionString);
  await sql.query(`CREATE TABLE IF NOT EXISTS sia_memory_files (
    file_key TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  for (const record of records) {
    await sql.query(
      "INSERT INTO sia_memory_files (file_key, content, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (file_key) DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()",
      [record.key, record.content],
    );
  }
  console.log(`Imported ${records.length} private SIA memory files into Neon.`);
}

main().catch((error) => {
  console.error(`Neon memory import failed: ${error.message}`);
  process.exitCode = 1;
});
