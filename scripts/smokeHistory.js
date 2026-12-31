"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

// Only the disposable server started by smokeBrowser. Seed old archives before
// the first read so no model requests, private chats or real accounts are used.
module.exports = async function smokeHistory(page, dataDir, wait) {
  const run = expression => page.evaluate(expression);
  assert.equal(await run("location.hostname"), "127.0.0.1");
  await wait(page, "historyLoadToken > 0 && !historyLoading", "initial history");
  const create = () => run('fetch("/api/conversations", {method:"POST"}).then(r=>r.json()).then(d=>d.conversation.id)');
  const id = await create();
  const other = await create();
  const root = path.join(dataDir, "sessions");
  const folders = await fs.readdir(root);
  const owners = [];
  for (const folder of folders) {
    const list = await fs.readFile(path.join(root, folder, "conversations.json"), "utf8").catch(e => {
      if (e.code !== "ENOENT") throw e;
    });
    if (list && JSON.parse(list).conversations.some(item => item.id === id)) owners.push(folder);
  }
  assert.equal(owners.length, 1);
  const records = Array.from({length:126}, (_, i) => ({
    id: randomUUID(), role: i % 2 ? "assistant" : "user",
    content: "Archive message " + i, at: new Date(Date.UTC(2025, 3, 1, 0, i)).toISOString(),
  }));
  const seed = async (conversation, messages) => {
    assert.match(conversation, /^[a-f0-9-]{36}$/);
    const dir = path.join(root, owners[0] + "_" + conversation.replaceAll("-", ""));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "chat-history.jsonl"), messages.map(m => JSON.stringify(m)).join("\n") + "\n", { flag: "wx" });
  };
  await seed(id, records);
  const legacy = records.map(m => ({...m, content: "Legacy " + m.content}));
  delete legacy[76].id;
  delete legacy[26].id;
  legacy[51].id = legacy[1].id;
  await seed(other, legacy);

  const choose = async key => {
    await run("selectConversation(" + JSON.stringify(key) + ").then(()=>true)");
    await wait(page, "activeConversationId === " + JSON.stringify(key) + " && !historyLoading", "chat selection");
  };
  const displayed = () => run(`[...chatWindow.querySelectorAll(".msg")].map(el => ({
    id: el.dataset.messageId, content: el.querySelector(".bubble").textContent.trim(), at: el.querySelector("time")?.dateTime
  }))`);
  const layouts = async () => (await page.send("Performance.getMetrics")).metrics.find(m=>m.name === "LayoutCount").value;
  const older = async () => {
    const start = await layouts();
    const top = await run(`(() => {
      chatWindow.scrollTop = 0;
      window.historyBatches = [];
      window.historyObserver = new MutationObserver(events=>{
        for (const event of events) {
          const count = [...event.addedNodes].filter(node=>node.matches?.(".msg")).length;
          if (count) historyBatches.push(count);
        }
      });
      historyObserver.observe(chatWindow, {childList:true});
      window.firstVisibleTest = chatWindow.querySelector(".msg");
      const y = firstVisibleTest.getBoundingClientRect().top;
      document.getElementById("load-older-history").click();
      return y;
    })()`);
    await wait(page, "!historyLoading", "older messages");
    const delta = await run("firstVisibleTest.getBoundingClientRect().top") - top;
    const count = (await displayed()).length;
    console.log("Older page", count, "messages, layouts", await layouts() - start, "anchor shift", delta);
    assert.deepEqual(await run("historyObserver.disconnect(); historyBatches"), [count === 100 ? 50 : 26]);
    assert.ok(Math.abs(delta) <= 2, "the previous first message must stay in view");
  };
  await page.send("Performance.enable");
  await run("refreshConversationList().then(()=>true)");
  await choose(id);
  const expected = records.map(({id, content, at}) => ({id, content, at}));
  assert.deepEqual(await displayed(), expected.slice(-50));
  await older();
  assert.deepEqual(await displayed(), expected.slice(-100));
  await older();
  assert.deepEqual(await displayed(), expected);
  assert.equal(await run("document.getElementById('load-older-history').hidden"), true);
  await choose(other);
  const initial = await displayed();
  assert.equal(initial.length, 50);
  const exportIds = () => run('fetch("/api/memory/export").then(r=>r.json()).then(d=>d.conversations.map(c=>[c.conversation.id,c.messages.map(m=>m.id)]))');
  const archives = new Map(await exportIds());
  assert.equal(archives.get(other).length, legacy.length, "backup must include every page");
  assert.ok(initial.every(m => m.id), "all restored rows need stable pagination IDs");
  await older();
  await older();
  const restored = await displayed();
  assert.equal(new Set(restored.map(m=>m.id)).size, legacy.length);
  assert.deepEqual(restored.map(m=>m.content), legacy.map(m=>m.content));
  await run("window.beforeHistoryReload = true; true");
  await page.send("Page.reload", {ignoreCache:true});
  await wait(page, "!window.beforeHistoryReload && typeof historyLoadToken !== 'undefined' && historyLoadToken > 0 && !historyLoading", "restored legacy chat");
  assert.equal(await run("activeConversationId"), other);
  assert.deepEqual(await displayed(), initial);
  assert.deepEqual(archives.get(id), expected.map(m=>m.id));
  assert.deepEqual(archives.get(other), restored.map(m=>m.id));

  // Hold a real older-page response until after switching conversations.
  await run(`(() => {
    const fetchPage = window.fetch;
    window.fetch = async function(url, opts) {
      if (typeof url !== "string" || !url.startsWith("/api/history?") || !url.includes("before=")) {
        return fetchPage.call(this, url, opts);
      }
      window.fetch = fetchPage;
      const response = await fetchPage.call(this, url, opts);
      await new Promise(resolve => window.releasePage = resolve);
      return response;
    };
    input.value = "Draft for the other chat";
    document.getElementById("load-older-history").click();
    return true;
  })()`);
  await wait(page, "typeof window.releasePage === 'function'", "older server response");
  await choose(id);
  assert.equal(await run("input.value"), "");
  await run("window.releasePage(); new Promise(resolve=>setTimeout(()=>resolve(true),0))");
  assert.deepEqual(await displayed(), expected.slice(-50));
  await choose(other);
  assert.equal(await run("input.value"), "Draft for the other chat");
  assert.deepEqual(await displayed(), initial);
  console.log("Verified two 126-message transcripts, late response isolation, draft switching, reload and full backup.");
};
