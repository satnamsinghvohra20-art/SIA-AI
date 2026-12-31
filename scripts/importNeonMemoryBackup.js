require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const { neon } = require("@neondatabase/serverless");
const { toMemoryRecords, importRecords } = require("../server/memoryImport");

async function main() {
  const [backupPath, option, ...extra] = process.argv.slice(2);
  if (!backupPath || extra.length || ![undefined, "--check-only", "--replace-existing"].includes(option)) {
    console.error("Usage: node scripts/importNeonMemoryBackup.js <private-backup.json> [--check-only | --replace-existing]");
    process.exitCode = 1;
    return;
  }
  const backup = JSON.parse(fs.readFileSync(path.resolve(backupPath), "utf8"));
  const records = toMemoryRecords(backup);
  if (option === "--check-only") {
    console.log(`Validated ${records.length} memory files. No database writes.`);
    return;
  }
  const connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("Set NEON_DATABASE_URL before importing the private memory backup.");
    process.exitCode = 1;
    return;
  }
  await importRecords(neon(connectionString), records, { replace: option === "--replace-existing" });
  console.log(`Imported ${records.length} private SIA memory files into Neon.`);
}

main().catch((error) => {
  console.error(error?.code === "23505"
    ? "Import stopped. Existing records conflict with the backup. Review the target before replacing data."
    : "Import failed. Check the backup format, database configuration and connection.");
  process.exitCode = 1;
});
