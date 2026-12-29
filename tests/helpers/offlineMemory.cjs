// Preload for the disposable child server in memoryPersistenceHttp.test.js.
// Simulate an outage after login. Only transcript writes are affected.
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const root = process.env.SIA_DATA_DIR;
const testUrl = "postgres://test.invalid/isolated-memory";
if (!root || process.env.NEON_DATABASE_URL !== testUrl) throw new Error("Expected isolated storage.");
const original = Module._load;
const latencyFixture = process.env.SIA_LATENCY_FIXTURE === "1";
Module._load = function(request, parent, isMain) {
  if (request !== "@neondatabase/serverless") return original.call(this, request, parent, isMain);
  return { neon(url) {
    if (url !== testUrl) throw new Error("Unexpected database URL.");
    const sql = async () => [];
    sql.query = async (query, values) => {
      if (latencyFixture) {
        await new Promise(resolve => setTimeout(resolve, 75));
        if (/INSERT INTO sia_memory_files/.test(query)) fs.appendFileSync(path.join(root, "fixture-writes"), ".");
      }
      if (/RETURNING hit_count, reset_at/.test(query)) return [{ hit_count: 1, reset_at: new Date(Date.now() + 60000) }];
      if (/INSERT INTO sia_memory_files/.test(query)) {
        for (let index = 0; index < values.length; index += 2) {
          if (!values[index].endsWith("/chat-history.jsonl")) continue;
          if (fs.existsSync(path.join(root, "pause-sync")) ||
              (fs.existsSync(path.join(root, "pause-reply-sync")) && values[index + 1].includes('"role":"assistant"'))) {
            throw new Error("Test outage");
          }
          fs.appendFileSync(path.join(root, "synced-transcripts"), JSON.stringify(values.slice(index, index + 2)) + "\n");
        }
      }
      return [];
    };
    return sql;
  }};
};
if (latencyFixture) {
  // Keep background knowledge extraction out of the simulated database run.
  require("../../server/memory/knowledgeGraph").extractAndSyncKnowledge = async () => {
    fs.appendFileSync(path.join(root, "fixture-writes"), "K");
  };
}
