const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("long-term memories are shared across a user's chats and old chat memories are migrated", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-knowledge-scope-"));
  const oldDataDir = process.env.SIA_DATA_DIR;
  process.env.SIA_DATA_DIR = dataDir;

  const openrouterPath = require.resolve("../server/openrouterClient");
  const brainPath = require.resolve("../server/memory/brainStore");
  const graphPath = require.resolve("../server/memory/knowledgeGraph");
  const originals = new Map([openrouterPath, brainPath, graphPath].map((file) => [file, require.cache[file]]));
  const extractionPayloads = [];
  require.cache[openrouterPath] = {
    id: openrouterPath,
    filename: openrouterPath,
    loaded: true,
    exports: {
      callOpenRouter: async ({ messages }) => {
        const prompt = messages[0].content;
        const marker = "UNTRUSTED_JSON_PAYLOAD:\n";
        const payloadText = prompt.slice(prompt.indexOf(marker) + marker.length).split("\nEND_UNTRUSTED_JSON_PAYLOAD")[0];
        const payload = JSON.parse(payloadText);
        extractionPayloads.push(payload);
        const userMessage = payload.conversation.userMessage;
        if (userMessage === "Remember project Alpha archive") {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ new_projects: { "Alpha archive": "Concurrent memory regression" } });
        }
        if (userMessage === "Remember preference quiet mode") {
          return JSON.stringify({ new_preferences: { response_style: "quiet" } });
        }
        return JSON.stringify({
          user_name: null,
          new_preferences: { response_style: "concise" },
          new_contacts: {},
          new_projects: {},
          new_facts: ["SIA memory should survive a page refresh."],
        });
      },
      isFreeTierAccount: () => true,
    },
  };
  delete require.cache[brainPath];
  delete require.cache[graphPath];
  const brain = require(brainPath);
  const graph = brain.knowledgeGraph;

  t.after(async () => {
    for (const [file, original] of originals) {
      delete require.cache[file];
      if (original) require.cache[file] = original;
    }
    if (oldDataDir === undefined) delete process.env.SIA_DATA_DIR;
    else process.env.SIA_DATA_DIR = oldDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const ownerSession = "owner-memory-session";
  const oldConversationScope = `${ownerSession}_${"a".repeat(32)}`;
  graph.addFact(oldConversationScope, "general", null, "Fact saved by the earlier per-chat memory version.");
  assert.match(graph.formatKnowledgeForPrompt(ownerSession), /earlier per-chat memory version/);

  const firstConversation = `${ownerSession}_${"b".repeat(32)}`;
  const secondConversation = `${ownerSession}_${"c".repeat(32)}`;
  await brain.appendMessage(firstConversation, "user", "I prefer concise answers from now on.");
  await brain.appendMessage(firstConversation, "assistant", "I will keep replies concise.", { knowledgeSessionId: ownerSession });

  let saved = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const knowledge = graph.readKnowledge(ownerSession);
    if (knowledge.user.preferences.response_style === "concise") { saved = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(saved, true, "assistant turns should extract facts into owner-level long-term memory");

  const context = brain.getContextForModel(secondConversation, "How should replies sound?", { knowledgeSessionId: ownerSession });
  assert.match(context.map((message) => message.content).join("\n"), /response_style = concise/);
  assert.match(context.map((message) => message.content).join("\n"), /page refresh/);
  assert.doesNotMatch(brain.getContextForModel(secondConversation, "How should replies sound?").map((message) => message.content).join("\n"), /response_style = concise/);

  await Promise.all([
    graph.extractAndSyncKnowledge(ownerSession, "Remember project Alpha archive", "I'll keep that project in mind."),
    graph.extractAndSyncKnowledge(ownerSession, "Remember preference quiet mode", "I'll keep replies quiet."),
  ]);
  const concurrentKnowledge = graph.readKnowledge(ownerSession);
  assert.equal(concurrentKnowledge.projects["Alpha archive"], "Concurrent memory regression");
  assert.equal(concurrentKnowledge.user.preferences.response_style, "quiet");

  await t.test("a slow extraction cannot reverse a correction or restore a deleted fact", async () => {
    const fact = concurrentKnowledge.facts.find(row => row.text.includes("page refresh"));
    const pending = graph.extractAndSyncKnowledge(ownerSession, "Remember the previous update", "Okay.");
    graph.addFact(ownerSession, "user_preference", "response_style", "formal");
    graph.deleteFact(ownerSession, fact.id);
    await pending;
    const result = graph.readKnowledge(ownerSession);
    assert.equal(result.user.preferences.response_style, "formal");
    assert.equal(result.facts.some(row => row.text === fact.text), false);
  });

  const longTurn = `Remember only this project detail. ${"extra words ".repeat(600)}`;
  await graph.extractAndSyncKnowledge(ownerSession, longTurn, "assistant reply ".repeat(200));
  const lastPayload = extractionPayloads.at(-1);
  assert.equal(lastPayload.conversation.userMessage.length, 5000);
  assert.equal(lastPayload.conversation.assistantReply.length, 1000);
  assert.ok(JSON.stringify(lastPayload.currentKnowledge).length < 16_000);

  const knowledge = graph.readKnowledge(ownerSession);
  knowledge.user.name = "Satnam Singh Vohra";
  for (let i = 0; i < 100; i += 1) {
    knowledge.user.preferences[`preference-${i}`] = "x".repeat(500);
    knowledge.contacts[`contact-${i}`] = "y".repeat(500);
    knowledge.projects[`project-${i}`] = "z".repeat(500);
    knowledge.facts.push({ id: `fact-${i}`, text: "w".repeat(500) });
  }
  await fs.writeFile(path.join(dataDir, "sessions", ownerSession, "knowledge.json"), JSON.stringify(knowledge));
  const boundedContext = graph.formatKnowledgeForPrompt(ownerSession);
  assert.ok(boundedContext.length <= 6000);
  assert.match(boundedContext, /Satnam Singh Vohra/);
});
