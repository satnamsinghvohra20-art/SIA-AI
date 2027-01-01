"use strict";

// Windows Task Scheduler runs this private, local utility under the owner account.
// Only a successful byte-for-byte check by memorySnapshot.create can publish a file.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { neon } = require("@neondatabase/serverless");
const { parse } = require("dotenv");
const { create } = require("./memorySnapshot");

const KEEP = 30;
const managed = /^sia-daily-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.dpapi$/;
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

function validCopies(dir) {
  const copies = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const match = managed.exec(entry.name);
    if (!match || !entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    if (digest(file) === match[2]) copies.push({ name: entry.name, day: match[1] });
  }
  return copies.sort((a, b) => b.day.localeCompare(a.day));
}

function writeStatus(dir, fields) {
  const temp = path.join(dir, "status-" + randomUUID() + ".tmp");
  const json = JSON.stringify({ checkedAt: new Date().toISOString(), ...fields }, null, 2);
  fs.writeFileSync(temp, json + "\n", { flag: "wx", mode: 0o600, flush: true });
  fs.renameSync(temp, path.join(dir, "status.json"));
}

async function runDaily(dir, capture, now = new Date()) {
  const today = localDay(now);
  const info = fs.lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid automatic backup directory.");
  let stage = "check";
  try {
    const copies = validCopies(dir);
    const existing = copies.find(copy => copy.day === today);
    let name = existing?.name;
    if (!existing) {
      stage = "capture";
      // Staging and final destination share a private volume for an atomic rename.
      const temp = fs.mkdtempSync(path.join(dir, ".pending-"));
      try {
        const result = await capture(temp, current => {
          stage = current;
          writeStatus(dir, { ok: false, day: today, stage, running: true });
        });
        if (result?.verified !== true || !Number.isInteger(result.files) || result.files < 1 ||
            !/^sia-memory-backup-[\dTZ-]+\.dpapi$/.test(result.name)) throw new Error("Snapshot not verified.");
        stage = "publish";
        const pending = path.join(temp, result.name);
        const file = fs.lstatSync(pending);
        if (!file.isFile() || file.size === 0) throw new Error("Empty snapshot.");
        name = "sia-daily-" + today + "-" + digest(pending) + ".dpapi";
        fs.renameSync(pending, path.join(dir, name));
      } finally {
        // This unique staging folder belongs only to this attempt.
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }
    stage = "retention";
    const verified = existing ? copies : validCopies(dir);
    if (!verified.some(copy => copy.name === name)) throw new Error("Snapshot missing.");
    // Skip unrecognized, damaged, manual and future-dated copies.
    const eligible = verified.filter(copy => copy.day <= today);
    for (const old of eligible.slice(KEEP)) {
      if (old.day < today) fs.unlinkSync(path.join(dir, old.name));
    }
    const status = { ok: true, day: today, result: existing ? "already-verified" : "created", name };
    writeStatus(dir, status);
    return status;
  } catch (error) {
    const codes = new Set(["EACCES", "ENOENT", "ENOSPC", "ECONNREFUSED", "ENOTFOUND",
      "ETIMEDOUT", "ECONNRESET", "DPAPI_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT", "TimeoutError",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "28P01", "42P01"]);
    const code = [error?.code, error?.name, error?.sourceError?.name, error?.sourceError?.cause?.code,
      error?.cause?.code].find(value => codes.has(value));
    writeStatus(dir, { ok: false, day: today, stage, code });
    throw new Error("Automatic backup failed during " + stage + ".");
  }
}

async function main() {
  const [config, dir] = process.argv.slice(2);
  if (process.platform !== "win32" || !config || !dir || !path.isAbsolute(config) || !path.isAbsolute(dir)) {
    throw new Error("Expected absolute configuration and backup paths on Windows.");
  }
  await runDaily(dir, (temp, progress) => {
    // Read the configured connection only when a new snapshot is due. Never
    // pass the .env contents to child processes or put them in the task action.
    const settings = parse(fs.readFileSync(config));
    const url = new URL(settings.NEON_DATABASE_URL || settings.DATABASE_URL);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname.endsWith(".neon.tech")) {
      throw new Error("Expected a Neon database.");
    }
    const sql = neon(url.href, { fetchOptions: { signal: AbortSignal.timeout(60_000) } });
    return create(sql, temp, progress);
  });
}

if (require.main === module) main().catch(() => {
  console.error("SIA automatic backup failed. Check the private status file and Task Scheduler.");
  process.exitCode = 1;
});

module.exports = { runDaily, validCopies, localDay };
