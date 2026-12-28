const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("forgetting conversation context preserves transcript, long-term facts, and current task", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-forget-context-"));
  const oldDataDir = process.env.SIA_DATA_DIR;
  process.env.SIA_DATA_DIR = dataDir;
  const openrouterPath = require.resolve("../server/openrouterClient");
  const brainPath = require.resolve("../server/memory/brainStore");
  const graphPath = require.resolve("../server/memory/knowledgeGraph");
  const originals = new Map([openrouterPath, brainPath, graphPath].map((file) => [file, require.cache[file]]));
  require.cache[openrouterPath] = { id: openrouterPath, filename: openrouterPath, loaded: true, exports: {
    callOpenRouter: async () => "Summary should not be needed in this test.",
    isFreeTierAccount: () => true,
  } };
  delete require.cache[brainPath];
  delete require.cache[graphPath];
  const brain = require(brainPath);
  t.after(async () => {
    for (const [file, original] of originals) {
      delete require.cache[file];
      if (original) require.cache[file] = original;
    }
    if (oldDataDir === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = oldDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const sessionId = "forget-context-test";
  brain.startTask(sessionId, "Keep the current task active", ["Finish this task"]);
  await brain.appendMessage(sessionId, "user", "The private orchid code is violet-731.");
  const state = brain.readState(sessionId);
  state.chat_summary = "The user discussed private orchid details.";
  brain.writeState(sessionId, state);
  brain.knowledgeGraph.addFact(sessionId, "user_preference", "tone", "concise");
  const before = brain.readHistory(sessionId);

  const forgotten = await brain.forgetConversationContext(sessionId);
  assert.equal(forgotten.chat_summary, "");
  assert.deepEqual(forgotten.recent_messages, []);
  assert.equal(forgotten.current_task.goal, "Keep the current task active");
  assert.equal(forgotten.current_task.status, "in_progress");
  assert.equal(brain.readHistory(sessionId).total, before.total, "forgetting context must retain the transcript");
  assert.doesNotMatch(brain.getContextForModel(sessionId, "orchid details").map((message) => message.content).join("\n"), /violet-731|private orchid details/i);
  assert.match(brain.knowledgeGraph.formatKnowledgeForPrompt(sessionId), /concise/, "long-term knowledge remains separate from chat context");
});

test("forgetting context prevents an in-flight summary from restoring erased chat", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-forget-race-"));
  const oldDataDir = process.env.SIA_DATA_DIR;
  process.env.SIA_DATA_DIR = dataDir;
  let releaseSummary;
  let announceSummary;
  const summaryStarted = new Promise((resolve) => { announceSummary = resolve; });
  const openrouterPath = require.resolve("../server/openrouterClient");
  const brainPath = require.resolve("../server/memory/brainStore");
  const graphPath = require.resolve("../server/memory/knowledgeGraph");
  const originals = new Map([openrouterPath, brainPath, graphPath].map((file) => [file, require.cache[file]]));
  require.cache[openrouterPath] = { id: openrouterPath, filename: openrouterPath, loaded: true, exports: {
    callOpenRouter: () => { announceSummary(); return new Promise((resolve) => { releaseSummary = resolve; }); },
    isFreeTierAccount: () => true,
  } };
  delete require.cache[brainPath];
  delete require.cache[graphPath];
  const brain = require(brainPath);
  t.after(async () => {
    releaseSummary?.("Old summary must not return.");
    for (const [file, original] of originals) {
      delete require.cache[file];
      if (original) require.cache[file] = original;
    }
    if (oldDataDir === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = oldDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const sessionId = "forget-race-test";
  for (let i = 0; i < 21; i += 1) await brain.appendMessage(sessionId, "user", `Orchid history item ${i}.`);
  await summaryStarted;
  const forgetting = brain.forgetConversationContext(sessionId);
  releaseSummary("Old summary must not return.");
  await forgetting;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(brain.readState(sessionId).chat_summary, "");
  assert.deepEqual(brain.readState(sessionId).recent_messages, []);
});
