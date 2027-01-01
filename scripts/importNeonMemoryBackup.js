require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const { neon } = require("@neondatabase/serverless");
const { toMemoryRecords, importRecords } = require("../server/memoryImport");

async function main() {
  const [backupPath, option, ...extra] = process.argv.slice(2);
  const recoveryRole = option === "--recover-primary" ? "primary" : option === "--recover-invited" ? "invited" : null;
  if (!backupPath || extra.length || (!recoveryRole && ![undefined, "--check-only", "--replace-existing"].includes(option))) {
    console.error("Usage: node scripts/importNeonMemoryBackup.js <private-backup.json> [--check-only | --replace-existing | --recover-primary | --recover-invited]");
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
  if (recoveryRole) {
    // Legacy records have no verified owner association. Rebind only a
    // reviewed export, only on a separate recovery database, never in place.
    const { restoreTarget } = require("./memorySnapshot");
    const { bindLegacyExport } = require("../server/accounts/memoryIdentity");
    const target = new URL(restoreTarget(process.env));
    if (!connectionString || !target.hostname.endsWith(".neon.tech") || target.searchParams.get("sslmode") !== "require") {
      throw new Error("A separate Neon restore database and source configuration are required.");
    }
    const sql = neon(target.href);
    const [row] = await sql.query("SELECT state FROM sia_accounts WHERE record_key = $1", ["owner"]);
    const scoped = bindLegacyExport(backup, JSON.parse(row.state), recoveryRole);
    await importRecords(sql, toMemoryRecords(scoped));
    console.log("Imported the reviewed browser export into the selected owner's separate recovery database.");
    return;
  }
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
