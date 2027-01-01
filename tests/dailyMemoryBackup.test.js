"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runDaily, validCopies, localDay } = require("../scripts/dailyMemoryBackup");

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sia-daily-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const capture = async temp => {
  const name = "sia-memory-backup-2027-01-01T00-00-00-000Z.dpapi";
  fs.writeFileSync(path.join(temp, name), "placeholder ciphertext");
  return { verified: true, files: 1, name };
};
const day = n => new Date(2027, 0, n, 8, 0);
const status = dir => JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8"));

test("a scheduled run and a sign-in in one local day read the database only once", async t => {
  const dir = folder(t);
  let calls = 0;
  const create = temp => { calls++; return capture(temp); };
  const first = await runDaily(dir, create, new Date(2027, 0, 1, 0, 1));
  assert.equal(first.result, "created");
  assert.equal(first.day, "2027-01-01");
  assert.equal((await runDaily(dir, create, new Date(2027, 0, 1, 23, 59))).result, "already-verified");
  assert.equal(calls, 1);
  assert.equal(status(dir).name, first.name);
  await runDaily(dir, create, day(2));
  assert.equal(calls, 2);
  assert.equal(validCopies(dir).length, 2);
});

test("retention keeps 30 good daily copies and leaves manual files and damaged backups alone", async t => {
  const dir = folder(t);
  const original = path.join(dir, "sia-memory-backup-2026-12-24.dpapi");
  fs.writeFileSync(original, "manual");
  const bad = await runDaily(dir, capture, day(1));
  const damaged = path.join(dir, bad.name);
  fs.writeFileSync(damaged, "truncated");
  assert.equal((await runDaily(dir, async temp => {
    const r = await capture(temp);
    fs.writeFileSync(path.join(temp, r.name), "replacement ciphertext");
    return r;
  }, day(1))).result, "created");
  for (let i = 2; i <= 33; i++) await runDaily(dir, capture, day(i));
  const kept = validCopies(dir);
  assert.equal(kept.length, 30);
  assert.equal(kept.at(-1).day, localDay(day(4)));
  assert.equal(kept[0].day, localDay(day(33)));
  assert.equal(fs.readFileSync(original, "utf8"), "manual");
  assert.equal(fs.readFileSync(damaged, "utf8"), "truncated");
});

test("offline or incomplete capture never discards a good copy or publishes secrets", async t => {
  const dir = folder(t);
  for (let i = 1; i <= 30; i++) await runDaily(dir, capture, day(i));
  const before = validCopies(dir);
  for (const fail of [
    async () => { throw new Error("secret fixture body"); },
    async temp => ({ ...await capture(temp), verified: false }),
    async temp => ({ ...await capture(temp), files: 0 }),
    async temp => ({ ...await capture(temp), name: "../outside.dpapi" }),
  ]) {
    await assert.rejects(runDaily(dir, fail, day(31)), /^Error: Automatic backup failed during capture\.$/);
    assert.deepEqual(validCopies(dir), before);
    assert.equal(status(dir).ok, false);
    assert.doesNotMatch(JSON.stringify(status(dir)), /secret fixture/);
    assert.equal(fs.readdirSync(dir).some(name => name.startsWith(".pending-")), false);
  }
  assert.equal((await runDaily(dir, capture, day(31))).result, "created");
  assert.equal(status(dir).ok, true);
});

test("the private status file identifies a stopped step without recording database or error text", async t => {
  const dir = folder(t);
  for (const code of ["DPAPI_TIMEOUT", "private-value"]) {
    await assert.rejects(runDaily(dir, async (_temp, progress) => {
      progress("encrypt");
      assert.equal(status(dir).running, true);
      throw Object.assign(new Error("secret database URL"), { code });
    }, day(1)), /during encrypt/);
    const report = status(dir);
    assert.equal(report.stage, "encrypt");
    assert.equal(report.code, code === "DPAPI_TIMEOUT" ? code : undefined);
    assert.equal(report.running, undefined);
    assert.doesNotMatch(JSON.stringify(report), /private-value|secret database/);
  }
});
