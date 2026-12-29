const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const Module = require("node:module");

const previousEnv = {
  SIA_DATA_DIR: process.env.SIA_DATA_DIR,
  NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
  DATABASE_URL: process.env.DATABASE_URL,
};
const testDataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "sia-memory-lifecycle-"));
process.env.SIA_DATA_DIR = testDataDirectory;
delete process.env.NEON_DATABASE_URL;
delete process.env.DATABASE_URL;

let failSchemaCreation = false;
let failMemoryWrites = false;
let rejectGroupedSave = false;
let remoteRows = [];
const memoryWrites = [];

const originalModuleLoad = Module._load;
Module._load = function loadWithFakeNeon(request, parent, isMain) {
  if (request === "@neondatabase/serverless") return { neon: () => createFakeNeonSql() };
  return originalModuleLoad.call(this, request, parent, isMain);
};

function createFakeNeonSql() {
  const sql = async (strings) => {
    const query = Array.isArray(strings) ? strings.join(" ") : String(strings);
    if (/SELECT\s+file_key,\s*content/i.test(query)) return remoteRows;
    throw new Error("Unexpected test query.");
  };
  sql.query = async (query, params = []) => {
    if (/^\s*CREATE TABLE/i.test(query)) {
      if (failSchemaCreation) throw Object.assign(new Error("database unavailable"), { code: "ECONNREFUSED" });
      return [];
    }
    if (/^\s*INSERT INTO sia_memory_files/i.test(query)) {
      if (failMemoryWrites) throw Object.assign(new Error("database temporarily unavailable"), { code: "ECONNRESET" });
      if (rejectGroupedSave && params.length > 2) throw new Error("Simulated grouped write rejection");
      memoryWrites.push({ query, params });
      return [];
    }
    throw new Error("Unexpected test SQL statement.");
  };
  return sql;
}

const persistence = require("../server/memoryPersistence");
Module._load = originalModuleLoad;

test.after(() => {
  if (previousEnv.SIA_DATA_DIR === undefined) delete process.env.SIA_DATA_DIR;
  else process.env.SIA_DATA_DIR = previousEnv.SIA_DATA_DIR;
  if (previousEnv.NEON_DATABASE_URL === undefined) delete process.env.NEON_DATABASE_URL;
  else process.env.NEON_DATABASE_URL = previousEnv.NEON_DATABASE_URL;
  if (previousEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousEnv.DATABASE_URL;
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
});

test("memory persistence initializes, restores remote files, and recovers after a transient save failure", async () => {
  await persistence.initialize();
  assert.equal(persistence.getStatus(), "disabled");

  const localKnowledge = path.join(testDataDirectory, "knowledge.json");
  const localConversation = path.join(testDataDirectory, "sessions", "local_session", "chat-history.jsonl");
  await fs.promises.mkdir(path.dirname(localConversation), { recursive: true });
  await fs.promises.writeFile(localKnowledge, "{\"profile\":\"local\"}");
  await fs.promises.writeFile(localConversation, "local transcript");
  remoteRows = [{
    file_key: "sessions/remote_session/brain-state.json",
    content: "{\"summary\":\"remote summary\"}",
  }];

  process.env.NEON_DATABASE_URL = "postgres://test.invalid/sia";
  failSchemaCreation = true;
  await assert.rejects(persistence.initialize(), /database unavailable/);
  assert.equal(persistence.getStatus(), "degraded");

  failSchemaCreation = false;
  await persistence.initialize();
  assert.equal(persistence.getStatus(), "connected");
  assert.equal(
    await fs.promises.readFile(path.join(testDataDirectory, "sessions", "remote_session", "brain-state.json"), "utf8"),
    "{\"summary\":\"remote summary\"}",
  );
  assert.ok(memoryWrites.some((write) => write.params[0] === "knowledge.json"));
  assert.ok(memoryWrites.some((write) => write.params[0] === "sessions/local_session/chat-history.jsonl"));

  const state = path.join(testDataDirectory, "sessions", "local_session", "brain-state.json");
  const runTurn = () => persistence.withWriteScope(async () => {
    persistence.trackFile(localConversation);
    persistence.trackFile(state, "earlier state");
    persistence.trackFile(state, "current state");
    await persistence.flush();
  });
  let start = memoryWrites.length;
  await Promise.all([runTurn(), persistence.withWriteScope(async () => {
    persistence.trackFile(localKnowledge, "unrelated knowledge");
    await persistence.flush();
  })]);
  const group = memoryWrites.slice(start);
  assert.equal(group.length, 2);
  const paired = group.find(row => row.params.length === 4);
  assert.deepEqual(paired.params, ["sessions/local_session/chat-history.jsonl", "local transcript",
    "sessions/local_session/brain-state.json", "current state"]);
  assert.match(paired.query, /VALUES \(\$1, \$2, NOW\(\)\), \(\$3, \$4, NOW\(\)\) ON CONFLICT/);
  assert.doesNotMatch(paired.query, /local_session|current state/);
  assert.ok(group.some(row => row.params[0] === "knowledge.json" && row.params.length === 2));
  start = memoryWrites.length;
  rejectGroupedSave = true;
  await runTurn();
  rejectGroupedSave = false;
  assert.deepEqual(memoryWrites.slice(start).map(row => row.params[1]).sort(), ["current state", "local transcript"]);
  assert.equal(persistence.getStatus(), "connected");

  failMemoryWrites = true;
  await fs.promises.writeFile(localConversation, "newest transcript");
  persistence.trackFile(localConversation);
  await assert.rejects(persistence.flush(), /could not confirm saving memory/);
  assert.equal(persistence.getStatus(), "degraded");

  failMemoryWrites = false;
  await fs.promises.writeFile(localConversation, "recovered transcript");
  persistence.trackFile(localConversation);
  await persistence.flush();
  assert.equal(memoryWrites.at(-1).params[1], "recovered transcript");
  assert.equal(persistence.getStatus(), "connected");

  // A failed file may never be edited again. Recovery cannot depend on a
  // new chat request, especially when another file has already succeeded.
  failMemoryWrites = true;
  await fs.promises.writeFile(localConversation, "last turn before the outage");
  persistence.trackFile(localConversation);
  await assert.rejects(persistence.flush(), /could not confirm saving memory/);
  failMemoryWrites = false;
  const deadline = Date.now() + 6500;
  while (persistence.getStatus() !== "connected" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(persistence.getStatus(), "connected");
  assert.equal(memoryWrites.at(-1).params[1], "last turn before the outage");
  assert.equal(memoryWrites.filter(write => write.params[1] === "last turn before the outage").length, 1);
});
