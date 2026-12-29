const fs = require("fs");
const { AsyncLocalStorage } = require("node:async_hooks");
const path = require("path");
const { neon } = require("@neondatabase/serverless");
const { resolveDataDirectory } = require("./dataDirectory");
const { logStructuredEvent } = require("./structuredLogger");
const { parseConversationIndex } = require("./conversationIndex");

const DATA_DIR = resolveDataDirectory();
const SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_SESSION_ID = /^[a-zA-Z0-9_-]{1,128}_[a-f0-9]{32}$/i;
const ALLOWED_ROOT_FILES = new Set(["knowledge.json"]);
const ALLOWED_SESSION_FILES = new Set([
  "brain-state.json",
  "chat-history.jsonl",
  "conversations.json",
  "knowledge.json",
]);
const syncQueue = new Map();
const scheduled = new Map();
const saveGroups = new WeakMap();
const failedKeys = new Set();
const writeScope = new AsyncLocalStorage();
let recoveryTimer = null;
let recoveryDelay = 2000;
let sql = null;
let readyPromise = null;
let persistenceState = "disabled";
let persistenceInitialized = false;

function memoryKeyForPath(filePath) {
  const relative = path.relative(DATA_DIR, path.resolve(filePath));
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  const key = relative.split(path.sep).join("/");
  if (ALLOWED_ROOT_FILES.has(key)) return key;
  const parts = key.split("/");
  if (parts.length !== 3 || parts[0] !== "sessions" || !ALLOWED_SESSION_FILES.has(parts[2])) return null;
  if (!SESSION_ID.test(parts[1]) && !CONVERSATION_SESSION_ID.test(parts[1])) return null;
  return key;
}

async function readLocalMemoryFiles() {
  const files = [];
  const addIfAllowed = async (filePath) => {
    const key = memoryKeyForPath(filePath);
    if (!key) return;
    try {
      const [content, stat] = await Promise.all([
        fs.promises.readFile(filePath, "utf8"),
        fs.promises.stat(filePath),
      ]);
      files.push({ key, content, updatedAt: stat.mtimeMs });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  };

  await addIfAllowed(path.join(DATA_DIR, "knowledge.json"));
  const sessionsRoot = path.join(DATA_DIR, "sessions");
  let entries;
  try {
    entries = await fs.promises.readdir(sessionsRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    for (const name of ALLOWED_SESSION_FILES) {
      await addIfAllowed(path.join(sessionsRoot, entry.name, name));
    }
  }
  return files;
}

async function writeLocalMemoryFile(key, content) {
  const absolutePath = path.resolve(DATA_DIR, ...key.split("/"));
  if (memoryKeyForPath(absolutePath) !== key) throw new Error("Invalid memory record key.");
  await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true });
  const temporaryPath = `${absolutePath}.${process.pid}.restore.tmp`;
  await fs.promises.writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600 });
  await fs.promises.rename(temporaryPath, absolutePath);
}

async function retry(operation, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function readSnapshot(key, snapshot) {
  const absolutePath = path.resolve(DATA_DIR, ...key.split("/"));
  // Windows cannot always replace a file during an asynchronous read. For
  // append-only transcripts and retries, close the handle before yielding.
  const content = snapshot ?? (process.platform === "win32"
    ? fs.readFileSync(absolutePath, "utf8")
    : await fs.promises.readFile(absolutePath, "utf8"));
  if (key.endsWith("/conversations.json")) parseConversationIndex(content);
  return content;
}

async function persistFileKey(key, snapshot) {
  const content = await readSnapshot(key, snapshot);
  await retry(() => sql.query(
    "INSERT INTO sia_memory_files (file_key, content, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (file_key) DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()",
    [key, content],
  ));
}

// The transcript, state and chat list usually change together. Write them
// in one round trip without joining different HTTP requests or waiting for
// a different file's in-flight upload. On failure each key retains its own
// retries, warning and recovery status.
function scheduleUpload(scope, key, batch) {
  const previous = syncQueue.get(key);
  if (!scope || previous) {
    return (previous || Promise.resolve()).catch(() => {}).then(() => new Promise(resolve => setImmediate(resolve))).then(() => {
      scheduled.delete(key);
      return persistFileKey(key, batch.snapshot);
    });
  }
  let group = saveGroups.get(scope);
  if (!group) {
    const files = new Map();
    const upload = new Promise(resolve => setImmediate(resolve)).then(async () => {
      if (saveGroups.get(scope)?.files === files) saveGroups.delete(scope);
      for (const name of files.keys()) scheduled.delete(name);
      if (files.size === 1) return false;
      const rows = await Promise.all([...files].map(async ([name, item]) =>
        [name, await readSnapshot(name, item.snapshot)]));
      // Large transcripts still get the full size allowance of one request.
      if (rows.reduce((n, row) => n + Buffer.byteLength(row[1]), 0) > 1024 * 1024) return false;
      const slots = rows.map((_, i) => "($" + (i * 2 + 1) + ", $" + (i * 2 + 2) + ", NOW())");
      await sql.query(
        "INSERT INTO sia_memory_files (file_key, content, updated_at) VALUES " + slots.join(", ") +
        " ON CONFLICT (file_key) DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()",
        rows.flat(),
      );
      return true;
    }).catch(error => {
      logStructuredEvent("memory.persistence", { action: "batch_retry", status: "failed", code: error?.code || "MEMORY_BATCH_FAILED" });
      return false;
    });
    group = { files, upload };
    saveGroups.set(scope, group);
  }
  group.files.set(key, batch);
  if (group.files.size >= 4) saveGroups.delete(scope);
  return group.upload.then(saved => saved ? undefined : persistFileKey(key, batch.snapshot));
}

function localFilesMissingFromRemote(remoteRows, localFiles) {
  const remoteKeys = new Set();
  for (const row of Array.isArray(remoteRows) ? remoteRows : []) {
    const key = String(row?.file_key || "");
    if (memoryKeyForPath(path.resolve(DATA_DIR, ...key.split("/"))) === key) remoteKeys.add(key);
  }
  return (Array.isArray(localFiles) ? localFiles : []).filter((file) =>
    typeof file?.key === "string"
    && memoryKeyForPath(path.resolve(DATA_DIR, ...file.key.split("/"))) === file.key
    && !remoteKeys.has(file.key)
  );
}

function timestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function synchronizeMemoryFiles(remoteRows, localFiles, {
  writeLocal = writeLocalMemoryFile,
  insertRemote = (file) => retry(() => sql.query(
    "INSERT INTO sia_memory_files (file_key, content, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (file_key) DO NOTHING",
    [file.key, file.content],
  )),
  updateRemote = (file) => retry(() => sql.query(
    "INSERT INTO sia_memory_files (file_key, content, updated_at) VALUES ($1, $2, $3::timestamptz) ON CONFLICT (file_key) DO UPDATE SET content = EXCLUDED.content, updated_at = EXCLUDED.updated_at WHERE sia_memory_files.updated_at <= EXCLUDED.updated_at RETURNING file_key",
    [file.key, file.content, new Date(file.updatedAt).toISOString()],
  )),
  readRemote = async (key) => {
    const rows = await sql.query(
      "SELECT file_key, content, updated_at FROM sia_memory_files WHERE file_key = $1",
      [key],
    );
    return Array.isArray(rows) ? rows[0] || null : null;
  },
  logEvent = logStructuredEvent,
} = {}) {
  function validIndex(file) {
    if (!file.key.endsWith("/conversations.json")) return true;
    try { parseConversationIndex(file.content); return true; }
    catch {
      logEvent("memory.persistence", { action: "restore", status: "rejected", code: "INVALID_CONVERSATION_INDEX" });
      return false;
    }
  }
  const validRemoteRows = [];
  for (const row of Array.isArray(remoteRows) ? remoteRows : []) {
    const key = String(row?.file_key || "");
    if (memoryKeyForPath(path.resolve(DATA_DIR, ...key.split("/"))) !== key || typeof row?.content !== "string") {
      logEvent("memory.persistence", { action: "restore", status: "rejected", code: "INVALID_MEMORY_ROW" });
      continue;
    }
    validRemoteRows.push({ key, content: row.content, updatedAt: row.updated_at });
  }

  const localByKey = new Map();
  for (const file of Array.isArray(localFiles) ? localFiles : []) {
    if (typeof file?.key !== "string"
      || memoryKeyForPath(path.resolve(DATA_DIR, ...file.key.split("/"))) !== file.key
      || typeof file.content !== "string") continue;
    if (validIndex(file)) localByKey.set(file.key, file);
  }

  let restored = 0;
  let localWins = 0;
  for (const remoteFile of validRemoteRows) {
    const localFile = localByKey.get(remoteFile.key);
    // Do not replace a valid index based solely on the timestamp of a
    // damaged copy. If neither copy is readable, retain the broken index
    // locally so the store refuses writes instead of seeding an empty list.
    if (!validIndex(remoteFile)) {
      if (!localFile) await writeLocal(remoteFile.key, remoteFile.content);
      continue;
    }
    if (localFile && localFile.content !== remoteFile.content
      && timestampMs(localFile.updatedAt) > timestampMs(remoteFile.updatedAt)) {
      const rows = await updateRemote(localFile);
      if (Array.isArray(rows) && rows.length === 0) {
        // A different SIA instance updated this key while startup reconciliation
        // was in progress. Prefer that newer database copy over a stale local read.
        const latestRemote = await readRemote(remoteFile.key);
        if (latestRemote && typeof latestRemote.content === "string"
          && validIndex({ key: remoteFile.key, content: latestRemote.content })) {
          await writeLocal(remoteFile.key, latestRemote.content);
          restored += 1;
        }
        continue;
      }
      localWins += 1;
      continue;
    }

    if (!localFile || localFile.content !== remoteFile.content) {
      await writeLocal(remoteFile.key, remoteFile.content);
      restored += 1;
    }
  }

  const missingLocalFiles = localFilesMissingFromRemote(
    validRemoteRows.map((row) => ({ file_key: row.key })),
    [...localByKey.values()],
  );
  for (const file of missingLocalFiles) await insertRemote(file);
  return { restored, seeded: missingLocalFiles.length, localWins };
}

// Retry only file writes, never the chat or device action that produced them.
// Read the current file again so a later edit or deletion supersedes old data.
function scheduleRecovery() {
  if (!persistenceInitialized || !sql || recoveryTimer || !failedKeys.size) return;
  recoveryTimer = writeScope.exit(() => setTimeout(() => {
    recoveryTimer = null;
    if (!persistenceInitialized || !sql) return;
    recoveryDelay = Math.min(recoveryDelay * 2, 60000);
    for (const key of failedKeys) {
      if (!syncQueue.has(key)) trackFile(path.resolve(DATA_DIR, ...key.split("/")));
    }
  }, recoveryDelay));
  recoveryTimer.unref();
}

function trackFile(filePath, snapshot) {
  if (!sql) return;
  const key = memoryKeyForPath(filePath);
  if (!key) return;
  writeScope.getStore()?.add(key);
  // Within one turn the user and assistant can update the same files.
  // Coalesce pending snapshots, but serialize behind any in-flight upload.
  if (scheduled.has(key)) {
    scheduled.get(key).snapshot = snapshot;
    return;
  }
  const batch = { snapshot };
  scheduled.set(key, batch);
  const pending = scheduleUpload(writeScope.getStore(), key, batch);
  syncQueue.set(key, pending);
  pending.then(() => {
    failedKeys.delete(key);
  }, (error) => {
    failedKeys.add(key);
    persistenceState = "degraded";
    logStructuredEvent("memory.persistence", { action: "save", status: "failed", code: error?.code || "MEMORY_SAVE_FAILED" });
  }).finally(() => {
    if (syncQueue.get(key) === pending) syncQueue.delete(key);
    if (failedKeys.size) scheduleRecovery();
    else {
      if (recoveryTimer) clearTimeout(recoveryTimer);
      recoveryTimer = null;
      recoveryDelay = 2000;
    }
    if (persistenceInitialized && sql && persistenceState === "degraded"
      && failedKeys.size === 0 && syncQueue.size === 0) {
      persistenceState = "connected";
    }
  });
}

function withWriteScope(run) {
  return writeScope.run(new Set(), run);
}

async function flush() {
  // Reads and independent chats must not wait for, or report errors from,
  // another request's saves. Outside HTTP requests, drain the whole queue.
  const keys = writeScope.getStore();
  while (syncQueue.size) {
    const pending = keys ? [...keys].map(key => syncQueue.get(key)).filter(Boolean) : [...syncQueue.values()];
    if (!pending.length) break;
    await Promise.allSettled(pending);
  }
  // A write can finish (and leave the queue) before the handler calls flush.
  // A subsequent successful write of the same file supersedes that failure.
  if (keys ? [...keys].some(key => failedKeys.has(key)) : failedKeys.size) {
    throw new Error("SIA could not confirm saving memory to the configured database.");
  }
}

async function initialize() {
  const connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    persistenceInitialized = false;
    persistenceState = "disabled";
    return;
  }
  if (readyPromise) return readyPromise;
  persistenceInitialized = false;
  readyPromise = (async () => {
    sql = neon(connectionString);
    persistenceState = "connecting";
    await sql.query(`CREATE TABLE IF NOT EXISTS sia_memory_files (
      file_key TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const remoteRows = await sql`SELECT file_key, content, updated_at FROM sia_memory_files ORDER BY file_key`;
    const localFiles = await readLocalMemoryFiles();
    await synchronizeMemoryFiles(remoteRows, localFiles);
    await flush();
    failedKeys.clear();
    persistenceInitialized = true;
    persistenceState = "connected";
  })().catch((error) => {
    persistenceInitialized = false;
    persistenceState = "degraded";
    readyPromise = null;
    sql = null;
    logStructuredEvent("memory.persistence", { action: "startup", status: "failed", code: error?.code || "MEMORY_STARTUP_FAILED" });
    throw error;
  });
  return readyPromise;
}

function getStatus() {
  return persistenceState;
}

module.exports = { initialize, flush, trackFile, withWriteScope, getStatus, memoryKeyForPath, localFilesMissingFromRemote, synchronizeMemoryFiles };
