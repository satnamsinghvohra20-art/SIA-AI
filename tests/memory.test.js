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
