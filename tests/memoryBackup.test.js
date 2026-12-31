"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { toMemoryRecords, importRecords } = require("../server/memoryImport");
const { create, openSnapshot, inspect, restoreTarget } = require("../scripts/memorySnapshot");

test("full database recovery requires an explicit separate destination", () => {
  const source = "postgres://branch-pooler.example.test/app?sslmode=require";
  const target = "postgres://other.example.test/rehearsal";
  assert.throws(() => restoreTarget({ NEON_DATABASE_URL: source }), /Missing/);
  for (const same of [source, "postgresql://branch.example.test/app"]) {
    assert.throws(() => restoreTarget({ DATABASE_URL: source, SIA_RESTORE_DATABASE_URL: same }), /matches/);
  }
  assert.equal(restoreTarget({ NEON_DATABASE_URL: source, SIA_RESTORE_DATABASE_URL: target }), target);
});

function example() {
  return {
    schemaVersion: 1, sessionId: "owner_session", knowledge: { facts: ["example"] },
    conversations: [{
      conversation: { id: "default", title: "Review" }, state: { chat_summary: "summary" },
      messages: [{ id: "m1", role: "user", content: "private backup fixture 🎤" }],
    }],
  };
}

const files = () => toMemoryRecords(example()).map(row => ({ ...row, updated_at: "2026-12-31 12:03:17.345678+00" }));

test("restore rejects an incomplete or ambiguous session instead of replacing data with empty records", () => {
  const b = example();
  const item = b.conversations[0];
  for (const invalid of [
    { knowledge: [] }, { conversations: [item, item] }, { conversations: [{ ...item, state: [] }] },
    { conversations: [{ ...item, messages: undefined }] }, { conversations: [{ ...item, messages: [null] }] },
    { conversations: [{ ...item, conversation: { id: "-".repeat(36) } }] },
    { conversations: [{ ...item, conversation: { id: "default", title: {} } }] },
  ]) assert.throws(() => toMemoryRecords({ ...b, ...invalid }));
});

test("snapshot validation preserves every record and rejects unknown file types, duplicates and corrupt transcripts", () => {
  const snapshot = { format: "sia-memory-files-v1", files: files() };
  assert.deepEqual(inspect(snapshot), { files: 4, conversations: 1, messages: 1, knowledge: 1, states: 1 });
  const row = snapshot.files[0];
  for (const invalid of [
    [], [row, row], [{ ...row, key: "accounts/owner.json" }], [{ ...row, key: "../knowledge.json" }],
    [{ ...row, key: "sessions/owner/chat-history.jsonl", content: "{partial" }],
  ]) assert.throws(() => inspect({ ...snapshot, files: invalid }));
});

test("restore uses one transaction with bound values and propagates database failures", async () => {
  const records = files();
  const transactions = [];
  const sql = {
    query: (query, args) => ({ query, args }),
    transaction: async statements => { transactions.push(statements); throw new Error("simulated rollback"); },
  };
  for (const options of [{}, { fresh: true }, { replace: true }]) {
    await assert.rejects(importRecords(sql, records, options), /simulated rollback/);
    const [ddl, write] = transactions.at(-1);
    assert.equal(ddl.query.includes("IF NOT EXISTS"), !options.fresh);
    assert.equal(write.query.includes("ON CONFLICT"), Boolean(options.replace));
    assert.equal(write.query.includes("owner_session"), false);
    assert.deepEqual(JSON.parse(write.args[0]), records);
  }
  assert.equal(transactions.length, 3);
  await assert.rejects(importRecords(sql, [], {}), /Invalid restore/);
});

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sia-archive-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("offline backup check uses no database and never echoes private input on errors", t => {
  const file = path.join(temporaryDirectory(t), "fixture.json");
  const check = () => spawnSync(process.execPath, [path.resolve(__dirname, "../scripts/importNeonMemoryBackup.js"), file, "--check-only"], {
    env: { ...process.env, DATABASE_URL: "", NEON_DATABASE_URL: "" }, encoding: "utf8", cwd: path.dirname(file),
  });
  fs.writeFileSync(file, JSON.stringify(example()));
  const ok = check();
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Validated 4 memory files/);
  fs.writeFileSync(file, "private backup fixture");
  const bad = check();
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stdout + bad.stderr, /private backup fixture/);
});

test("Windows protected snapshots reopen byte for byte and reject damaged ciphertext", { skip: process.platform !== "win32" }, async t => {
  const dir = temporaryDirectory(t);
  const rows = files();
  const result = await create({ query: async statement => {
    assert.match(statement, /^SELECT /);
    return rows;
  } }, dir);
  const file = path.join(dir, result.name);
  const encrypted = fs.readFileSync(file);
  assert.equal(encrypted.includes("private backup fixture"), false);
  assert.deepEqual(openSnapshot(file).snapshot.files, rows);
  encrypted[encrypted.length - 2] ^= 1;
  fs.writeFileSync(file, encrypted);
  assert.throws(() => openSnapshot(file));
});
