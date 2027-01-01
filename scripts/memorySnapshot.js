"use strict";

// Owner-operated backup utility. No HTTP endpoint, plaintext files or
// credentials in command arguments. Only the memory table is in scope.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { neon } = require("@neondatabase/serverless");
const { memoryKeyForPath } = require("../server/memoryPersistence");
const { resolveDataDirectory } = require("../server/dataDirectory");
const { parseConversationIndex } = require("../server/conversationIndex");
const { importRecords } = require("../server/memoryImport");

const format = "sia-memory-files-v1";

function protect(bytes, decrypt = false) {
  if (process.platform !== "win32") throw new Error("Windows is required.");
  const exe = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const action = decrypt ? "Unprotect" : "Protect";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$buffer = New-Object System.IO.MemoryStream",
    "[Console]::OpenStandardInput().CopyTo($buffer)",
    "$plainOrSealed = [Security.Cryptography.ProtectedData]::" + action +
      "($buffer.ToArray(), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::OpenStandardOutput().Write($plainOrSealed, 0, $plainOrSealed.Length)",
  ].join("\n");
  const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: bytes, windowsHide: true, timeout: 180_000, maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error?.code === "ETIMEDOUT") {
    throw Object.assign(new Error("Windows data protection timed out."), { code: "DPAPI_TIMEOUT" });
  }
  if (result.status !== 0 || !result.stdout?.length) throw new Error("Windows data protection failed.");
  return result.stdout;
}

function inspect(snapshot) {
  if (snapshot?.format !== format || !Array.isArray(snapshot.files) || !snapshot.files.length) {
    throw new Error("Missing or empty snapshot.");
  }
  const root = resolveDataDirectory();
  const keys = new Set();
  const counts = { files: 0, conversations: 0, messages: 0, knowledge: 0, states: 0 };
  for (const row of snapshot.files) {
    const { key, content, updated_at } = row;
    if (typeof key !== "string" || key !== memoryKeyForPath(path.join(root, key)) ||
        typeof content !== "string" || typeof updated_at !== "string" || !Number.isFinite(Date.parse(updated_at)) ||
        keys.has(key.toLowerCase())) throw new Error("Invalid or repeated memory record.");
    keys.add(key.toLowerCase());
    counts.files++;
    if (key.endsWith("/chat-history.jsonl")) {
      for (const line of content.split("\n").filter(line => line.trim())) {
        const message = JSON.parse(line);
        if (typeof message?.role !== "string" || typeof message.content !== "string") throw new Error("Invalid message.");
        counts.messages++;
      }
    } else if (key.endsWith("/conversations.json")) {
      counts.conversations += parseConversationIndex(content).length;
    } else {
      const data = JSON.parse(content);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid memory file.");
      if (key.endsWith("knowledge.json")) counts.knowledge++;
      else counts.states++;
    }
  }
  return counts;
}

function openSnapshot(file) {
  const bytes = protect(fs.readFileSync(file), true);
  const snapshot = JSON.parse(bytes.toString("utf8"));
  return { bytes, snapshot, counts: inspect(snapshot) };
}

async function create(sql, dir, progress = () => {}) {
  if (process.platform !== "win32") throw new Error("Windows is required.");
  progress("read");
  const files = await sql.query("SELECT file_key AS key, content, updated_at::text AS updated_at FROM sia_memory_files ORDER BY file_key");
  progress("validate");
  const snapshot = { format, createdAt: new Date().toISOString(), files };
  inspect(snapshot);
  const bytes = Buffer.from(JSON.stringify(snapshot));
  progress("encrypt");
  const encrypted = protect(bytes);
  progress("write");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = "sia-memory-backup-" + snapshot.createdAt.replace(/[:.]/g, "-") + ".dpapi";
  const file = path.join(dir, name);
  fs.writeFileSync(file, encrypted, { flag: "wx", mode: 0o600, flush: true });
  progress("verify");
  const verified = openSnapshot(file);
  if (!verified.bytes.equals(bytes)) throw new Error("Snapshot mismatch.");
  return { name, ...verified.counts, verified: true };
}

function restoreTarget(env) {
  const target = env.SIA_RESTORE_DATABASE_URL;
  if (!target) throw new Error("Missing restore target.");
  function database(url) {
    const { hostname, pathname } = new URL(url);
    return hostname.toLowerCase().replace(/-pooler\./, ".") + decodeURIComponent(pathname);
  }
  const destination = database(target);
  for (const source of [env.NEON_DATABASE_URL, env.DATABASE_URL]) {
    if (source && database(source) === destination) throw new Error("Restore target matches source.");
  }
  return target;
}

async function main() {
  const [command, file] = process.argv.slice(2);
  if (!["create", "verify", "restore"].includes(command) || !file) {
    console.error("Usage: node scripts/memorySnapshot.js create <folder> | verify <file> | restore <file>");
    process.exitCode = 1;
    return;
  }
  if (command === "verify") {
    console.log(JSON.stringify({ verified: true, ...openSnapshot(file).counts }));
    return;
  }
  require("dotenv").config({ quiet: true });
  if (command === "create") {
    const sql = neon(process.env.NEON_DATABASE_URL || process.env.DATABASE_URL);
    console.log(JSON.stringify(await create(sql, path.resolve(file))));
    return;
  }
  // Never default a full restore to a production connection. CREATE TABLE
  // deliberately fails if the target already contains SIA's memory table.
  const destination = restoreTarget(process.env);
  const { snapshot, counts } = openSnapshot(file);
  await importRecords(neon(destination), snapshot.files, { fresh: true });
  console.log(JSON.stringify({ restored: true, ...counts }));
}

if (require.main === module) main().catch(error => {
  const explanations = {
    DPAPI_TIMEOUT: "Windows data protection timed out. Check the file with verify before creating another copy.",
    "42P07": "Restore refused. The target table already exists. Choose an empty database.",
    ENOENT: "The selected file or folder could not be found.",
    EACCES: "Access denied to the selected file or folder.",
  };
  console.error(Object.hasOwn(explanations, error?.code) ? explanations[error.code] :
    "Memory operation failed. Check the Windows profile, file, database settings and separate restore target.");
  process.exitCode = 1;
});

module.exports = { inspect, create, openSnapshot, restoreTarget };
