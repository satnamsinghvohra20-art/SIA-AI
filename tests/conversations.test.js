const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("new chats keep transcripts separate and can be restored by id", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-conversations-test-"));
  const oldDataDir = process.env.SIA_DATA_DIR;
  process.env.SIA_DATA_DIR = dataDir;

  const storePath = require.resolve("../server/conversationStore");
  const brainPath = require.resolve("../server/memory/brainStore");
  const originals = new Map([storePath, brainPath].map((file) => [file, require.cache[file]]));
  delete require.cache[storePath];
  delete require.cache[brainPath];
  const store = require(storePath);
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

  const first = store.create("owner-session-a");
  const second = store.create("owner-session-a");
  const firstScope = store.resolveSessionId("owner-session-a", first.id);
  const secondScope = store.resolveSessionId("owner-session-a", second.id);
  await brain.appendMessage(firstScope, "user", "Remember the blue orchid project.");
  store.touch("owner-session-a", first.id, "user", "Remember the blue orchid project.");

  assert.notEqual(firstScope, secondScope);
  assert.equal(brain.readHistory(firstScope).messages.length, 1);
  assert.equal(brain.readHistory(secondScope).messages.length, 0);
  assert.match(brain.searchHistory(firstScope, "blue orchid")[0].content, /blue orchid/i);
  assert.deepEqual(brain.searchHistory(secondScope, "blue orchid"), []);
  assert.match(store.list("owner-session-a").find((item) => item.id === first.id).title, /^Remember the blue orchid project/);
  store.rename("owner-session-a", first.id, "Remember the blue orchid project.");
  store.touch("owner-session-a", first.id, "user", "Edited prompt", { previousFirstPrompt: "Remember the blue orchid project." });
  assert.equal(store.list("owner-session-a").find(item => item.id === first.id).title, "Remember the blue orchid project.");
  store.touch("owner-session-a", second.id, "user", "A first prompt");
  store.touch("owner-session-a", second.id, "user", "A revised second prompt", { previousFirstPrompt: null });
  assert.equal(store.list("owner-session-a").find(item => item.id === second.id).title, "A first prompt");
  assert.throws(() => store.resolveSessionId("owner-session-b", first.id), /not found/i);
  assert.throws(() => store.resolveSessionId("owner-session-a", "../../private"), /Invalid conversation id/i);
  await brain.appendMessage("owner-session-a", "user", "legacy transcript");
  assert.ok(store.list("owner-session-a").some(item => item.id === "default"));
  brain.eraseConversation("owner-session-a");
  store.remove("owner-session-a", "default");
  assert.equal(store.list("owner-session-a").some(item => item.id === "default"), false);
  assert.deepEqual(brain.readHistory("owner-session-a").messages, []);
  assert.equal(brain.readHistory(firstScope).messages.length, 1);
});
