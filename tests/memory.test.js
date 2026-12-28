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

  t.after(async () => {
    for (const [p, original] of originals) {
      delete require.cache[p];
      if (original) require.cache[p] = original;
    }
    if (oldDataDir === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = oldDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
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

  await t.test("failed turns remain searchable without entering recall, summaries or knowledge extraction", async sub => {
    const session = "interrupted-reply";
    const extract = sub.mock.method(graph, "extractAndSyncKnowledge", async () => {});
    for (let i = 0; i < 11; i++) {
      await brain.appendMessage(session, "user", "Unanswered cobalt " + i, { failedReply: true });
      await brain.appendMessage(session, "assistant", "Provider unavailable", { failedReply: true });
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(extract.mock.callCount(), 0);
    assert.equal(brain.readState(session).chat_summary, "");
    assert.equal(brain.searchHistory(session, "cobalt", 20).length, 11);
    assert.doesNotMatch(JSON.stringify(brain.getContextForModel(session, "cobalt")), /Unanswered cobalt|Provider unavailable/);
    const prompt = brain.readHistory(session).messages.at(-2);
    const { message } = brain.replaceRecentUserMessage(session, prompt.id, "New question");
    assert.equal(message.failedReply, undefined);
    assert.equal(brain.claimEditedMessage(session, prompt.id, "New question"), true);
    assert.equal(brain.getContextForModel(session).at(-1).content, "New question");
  });

  await t.test("unanswered retries do not displace a recent property enquiry from context", async () => {
    const session = "enquiry-retries";
    await brain.appendMessage(session, "user", "Budget 80 lakh in Mohali");
    await brain.appendMessage(session, "assistant", "What size?", { extractKnowledge: false });
    for (let i = 0; i < 4; i++) {
      await brain.appendMessage(session, "user", "2 bedrooms", { failedReply: true });
      await brain.appendMessage(session, "assistant", "Offline", { failedReply: true });
    }
    const messages = brain.getContextForModel(session, "Two bedrooms").filter(m => m.role !== "system");
    assert.deepEqual(messages.map(m => m.content), ["Budget 80 lakh in Mohali", "What size?"]);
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
