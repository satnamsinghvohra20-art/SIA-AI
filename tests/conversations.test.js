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
  assert.equal(store.hasConversation("owner-session-a", first.id), true);
  assert.equal(store.hasConversation("owner-session-b", first.id), false);
  const discarded = store.create("owner-session-a");
  store.remove("owner-session-a", discarded.id);
  assert.equal(store.hasConversation("owner-session-a", discarded.id), false);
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
  assert.equal(store.hasConversation("owner-session-a", "default"), false);
  assert.equal(store.list("owner-session-a").some(item => item.id === "default"), false);
  assert.deepEqual(brain.readHistory("owner-session-a").messages, []);
  assert.equal(brain.readHistory(firstScope).messages.length, 1);
});

test("a transcript missing a final newline cannot swallow the next saved message on reload", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-history-tail-"));
  const previous = process.env.SIA_DATA_DIR;
  const file = require.resolve("../server/memory/brainStore");
  const original = require.cache[file];
  t.after(async () => {
    delete require.cache[file];
    if (original) require.cache[file] = original;
    if (previous === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  });
  process.env.SIA_DATA_DIR = dir;
  const fresh = () => { delete require.cache[file]; return require(file); };
  const complete = JSON.stringify({ role: "user", id: "1", content: "old" });
  for (const [session, tail] of [["missing", ""], ["partial", '\n{"role":"user","content":']]) {
    const folder = path.join(dir, "sessions", session);
    await fs.mkdir(folder, { recursive: true });
    const archive = path.join(folder, "chat-history.jsonl");
    await fs.writeFile(archive, complete + tail);
    const brain = fresh();
    assert.equal(brain.readHistory(session).messages.length, 1);
    assert.equal(await fs.readFile(archive, "utf8"), complete + tail);
    await brain.appendMessage(session, "user", "next");
    await brain.appendMessage(session, "user", "last");
    assert.deepEqual(fresh().readHistory(session).messages.map(m => m.content), ["old", "next", "last"]);
  }
});

test("an unreadable chat index cannot be replaced with an empty or default-only list", async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-corrupt-index-"));
  const prior = process.env.SIA_DATA_DIR;
  const modulePath = require.resolve("../server/conversationStore");
  const cached = require.cache[modulePath];
  t.after(async () => {
    if (prior === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = prior;
    delete require.cache[modulePath];
    if (cached) require.cache[modulePath] = cached;
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  process.env.SIA_DATA_DIR = dataDir;
  delete require.cache[modulePath];
  const store = require(modulePath);
  const session = "corruption-check";
  const existing = store.create(session);
  const directory = path.join(dataDir, "sessions", session);
  const index = path.join(directory, "conversations.json");
  const priorIndex = await fs.readFile(index, "utf8");
  await fs.writeFile(path.join(directory, "chat-history.jsonl"), '{"role":"user","content":"Earlier chat"}\n');
  for (const damaged of ['{"conversations":[', '{}', '{"conversations":[null]}', '{"conversations":[{"id":"bad"}]}']) {
    await fs.writeFile(index, damaged);
    for (const action of [
      () => store.list(session), () => store.create(session),
      () => store.touch(session, "default", "user", "A different message"),
      () => store.resolveSessionId(session, existing.id),
    ]) assert.throws(action, { code: "CHAT_INDEX_UNAVAILABLE" });
    assert.equal(await fs.readFile(index, "utf8"), damaged);
  }
  await fs.writeFile(index, priorIndex);
  assert.ok(store.list(session).some(chat => chat.id === existing.id));
});
