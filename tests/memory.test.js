const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("chat archives paginate, recall older turns, and keep memory session-private", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-memory-test-"));
  const oldDataDir = process.env.SIA_DATA_DIR;
  process.env.SIA_DATA_DIR = dataDir;

  const openrouterPath = require.resolve("../server/openrouterClient");
  const brainPath = require.resolve("../server/memory/brainStore");
  const graphPath = require.resolve("../server/memory/knowledgeGraph");
  const originals = new Map([openrouterPath, brainPath, graphPath].map((p) => [p, require.cache[p]]));
  require.cache[openrouterPath] = { id: openrouterPath, filename: openrouterPath, loaded: true, exports: {
    callOpenRouter: async () => "Conversation summary preserved.", isFreeTierAccount: () => true,
  } };
  delete require.cache[brainPath];
  delete require.cache[graphPath];
  const brain = require(brainPath);
  const graph = brain.knowledgeGraph;

  const guide = path.resolve(__dirname, "../brain.md");
  const beforeGuide = await fs.readFile(guide, "utf8");
  brain.startTask(brain.DEFAULT_SESSION, "Private CLI task", ["Private CLI step"]);
  assert.match(await fs.readFile(path.join(dataDir, "sessions", "cli", "brain.md"), "utf8"), /Private CLI task/);
  assert.equal(await fs.readFile(guide, "utf8"), beforeGuide);

  t.after(async () => {
    for (const [p, original] of originals) {
      delete require.cache[p];
      if (original) require.cache[p] = original;
    }
    if (oldDataDir === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = oldDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  await t.test("a complete turn saves both records in one append and one snapshot per file", async turn => {
    const session = "complete-turn";
    const dir = path.join(dataDir, "sessions", session);
    brain.readState(session);
    const sync = require("node:fs");
    const append = turn.mock.method(sync, "appendFileSync");
    const rename = turn.mock.method(sync, "renameSync");
    const clientTurnId = require("node:crypto").randomUUID();
    const taskId = require("node:crypto").randomUUID();
    const at = "2026-04-01T00:00:00.000Z";
    const state = await brain.appendTurn(session, "Image request", "Image ready", {
      at, clientTurnId, extractKnowledge: false,
      mediaIntent: { kind: "image", generated: true, ready: true, taskId },
    });
    assert.equal(append.mock.callCount(), 1);
    assert.deepEqual(rename.mock.calls.map(call => path.basename(call.arguments[1])), ["brain-state.json", "brain.md"]);
    const archive = (await fs.readFile(path.join(dir, "chat-history.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(archive, state.recent_messages);
    assert.deepEqual(brain.readHistory(session).messages, archive);
    assert.deepEqual(brain.readState(session).recent_messages, archive);
    assert.deepEqual(archive.map(m => m.role), ["user", "assistant"]);
    assert.ok(archive.every(m => m.clientTurnId === clientTurnId));
    assert.notEqual(archive[0].id, archive[1].id);
    assert.equal(archive[0].at, at);
    assert.notEqual(archive[1].at, at);
    assert.equal(archive[0].mediaTaskId, undefined);
    assert.equal(archive[1].mediaTaskId, taskId);
    assert.deepEqual(brain.searchHistory(session, "request").map(m => m.id), [archive[0].id]);
    assert.deepEqual(brain.searchHistory(session, "ready").map(m => m.id), [archive[1].id]);
  });

  await t.test("recovery IDs cannot replace record IDs and are cleared on edit", async () => {
    const session = "recovery-fields";
    const id = require("node:crypto").randomUUID();
    await brain.appendMessage(session, "user", "First draft", {clientTurnId:id});
    await brain.appendMessage(session, "user", "Second", {clientTurnId:"private text"});
    await brain.appendMessage(session, "user", "Third", {clientTurnId:{id}});
    const [first, second, third] = brain.readHistory(session).messages;
    assert.equal(first.clientTurnId, id);
    assert.notEqual(first.id, id);
    assert.equal(second.clientTurnId, undefined);
    assert.equal(third.clientTurnId, undefined);
    const edited = brain.replaceRecentUserMessage(session, first.id, "Revised").message;
    assert.equal(edited.id, first.id);
    assert.equal(edited.clientTurnId, undefined);
    assert.equal(brain.readHistory(session).messages[0].clientTurnId, undefined);
  });

  await t.test("a locked Markdown snapshot cannot turn a saved message into a failed chat", async locked => {
    const sync = require("node:fs");
    const original = sync.renameSync;
    let denied = 0;
    locked.mock.method(sync, "renameSync", (source, target) => {
      if (target === path.join(dataDir, "sessions", "locked-preview", "brain.md")) {
        denied++;
        throw Object.assign(new Error("Test sharing conflict"), { code: "EPERM" });
      }
      return original(source, target);
    });
    await brain.appendMessage("locked-preview", "user", "Keep this message once.");
    assert.ok(denied > 0);
    assert.equal(brain.readState("locked-preview").recent_messages.length, 1);
    assert.deepEqual(brain.readHistory("locked-preview").messages.map(m => m.content), ["Keep this message once."]);
  });
  await brain.appendMessage("locked-preview", "user", "New message.");
  assert.equal(brain.readHistory("locked-preview").messages.length, 2);
  const regenerated = await fs.readFile(path.join(dataDir, "sessions", "locked-preview", "brain.md"), "utf8");
  assert.match(regenerated, /## snapshot: session\r?\nlocked-preview/);
  assert.ok(regenerated.includes(brain.readState("locked-preview").last_updated));

  for (let i = 0; i < 30; i++) {
    await brain.appendMessage("memory-test-a", "user", i === 0
      ? "Remember the blue orchid project uses a PostgreSQL archive."
      : `Conversation note number ${i}.`);
  }
  const newest = brain.readHistory("memory-test-a", { limit: 10 });
  assert.equal(newest.messages.length, 10);
  assert.equal(newest.total, 30);
  assert.equal(newest.hasMore, true);
  const older = brain.readHistory("memory-test-a", { before: newest.nextBefore, limit: 10 });
  assert.equal(older.messages.length, 10);
  assert.ok(older.messages[0].at <= newest.messages[0].at);
  const context = brain.getContextForModel("memory-test-a", "What database does the blue orchid project use?");
  assert.equal(context.filter((message) => message.role === "user").length, 8, "model context caps raw history at eight messages");
  assert.match(context.map((m) => m.content).join("\n"), /PostgreSQL archive/, "older relevant facts are retrieved from the full archive");

  const playbook = context.find((message) => message.role === "system" && message.content.includes("SIA TASK PLAYBOOK"));
  assert.ok(playbook, "the standing playbook is included in model context");
  assert.match(playbook.content, /To do:/);
  assert.match(playbook.content, /To ask:/);
  assert.match(playbook.content, /Never do:/);
  assert.match(brain.readState("memory-test-a").task_playbook.never_do.join(" "), /Never claim an action succeeded/);

  const legacyId = "memory-test-legacy";
  const legacyDir = path.join(dataDir, "sessions", legacyId);
  await fs.mkdir(legacyDir, { recursive: true });
  await fs.writeFile(path.join(legacyDir, "brain-state.json"), JSON.stringify({
    current_task: { id: null, goal: null, status: "idle", started_at: null },
    plan: [], decisions_log: [], chat_summary: "", memory_forget_before: null,
    recent_messages: [], blockers: [], last_updated: new Date().toISOString(),
  }));
  const migrated = brain.readState(legacyId);
  assert.match(migrated.task_playbook.to_do.join(" "), /Use an already open matching app/);
  assert.match(await fs.readFile(path.join(legacyDir, "brain-state.json"), "utf8"), /task_playbook/);
  const partialDir = path.join(dataDir, "sessions", "partial");
  await fs.mkdir(partialDir);
  const partialPath = path.join(partialDir, "brain-state.json");
  await fs.writeFile(partialPath, JSON.stringify({
    recent_messages: [{ role: "user", content: "Keep this previous turn." }],
    task_playbook: { to_ask: ["Ask before moving my meeting."] },
  }));
  // Refuse only the temporary migration file, leaving the source readable.
  await fs.mkdir(partialPath + ".tmp");
  const partial = brain.readState("partial");
  assert.equal(partial.recent_messages[0].content, "Keep this previous turn.");
  assert.deepEqual(partial.plan, []);
  assert.ok(partial.task_playbook.never_do.length);
  await fs.rmdir(partialPath + ".tmp");
  assert.ok(brain.getTaskPlaybook("partial").to_ask.includes("Ask before moving my meeting."));
  assert.ok(!brain.getTaskPlaybook(legacyId).to_ask.includes("Ask before moving my meeting."));
  assert.equal(brain.readState("partial").recent_messages[0].content, "Keep this previous turn.");
  graph.addFact("memory-test-a", "user_preference", "tone", "concise");
  assert.match(graph.formatKnowledgeForPrompt("memory-test-a"), /concise/);
  assert.doesNotMatch(graph.formatKnowledgeForPrompt("memory-test-b") || "", /concise/);
});

test("memory replacement retries Windows sharing conflicts without rewriting the destination", () => {
  const { replaceMemoryFile } = require("../server/replaceMemoryFile");
  const delays = [];
  const calls = [];
  const options = {
    platform: "win32", wait: delay => delays.push(delay),
    rename: (src, dest) => {
      calls.push([src, dest]);
      if (calls.length < 3) throw Object.assign(new Error("locked"), { code: "EPERM" });
    },
  };
  replaceMemoryFile("staged", "original", options);
  assert.deepEqual(delays, [4, 8]);
  assert.deepEqual(calls, Array(3).fill(["staged", "original"]));
  for (const [platform, code, retries] of [["win32", "EBUSY", 3], ["win32", "ENOSPC", 0], ["linux", "EPERM", 0]]) {
    delays.length = 0;
    const failure = Object.assign(new Error("save failed"), { code });
    assert.throws(() => replaceMemoryFile("staged", "original", {
      ...options, platform, rename() { throw failure; },
    }), error => error === failure);
    assert.equal(delays.length, retries);
  }
});
