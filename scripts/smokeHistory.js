"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

// Only the disposable server started by smokeBrowser. Seed old archives before
// the first read so no model requests, private chats or real accounts are used.
module.exports = async function smokeHistory(page, dataDir, wait, secondTab) {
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
  const displayed = () => run(`[...document.getElementById("chat-window").querySelectorAll(".msg")].map(el => ({
    id: el.dataset.messageId, content: el.querySelector(".bubble").textContent.trim(), at: el.querySelector("time")?.dateTime
  }))`);
  const visibleInChat = selector => run(`(() => {
    const chatWindow = document.getElementById("chat-window");
    const box = chatWindow.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
    const view = chatWindow.getBoundingClientRect();
    return Boolean(box?.height && box.bottom > view.top && box.top < view.bottom);
  })()`);
  const layouts = async () => (await page.send("Performance.getMetrics")).metrics.find(m=>m.name === "LayoutCount").value;
  const older = async () => {
    const start = await layouts();
    const top = await run(`(() => {
      const chatWindow = document.getElementById("chat-window");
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
  if (!secondTab) throw new Error("The second browser tab is required for chat-isolation coverage.");
  await page.send("Performance.enable");
  const runSecond = expression => secondTab.evaluate(expression);
  await wait(secondTab, "historyLoadToken > 0 && !historyLoading", "second tab initial history");
  await run("refreshConversationList().then(()=>true)");
  await runSecond("refreshConversationList().then(()=>true)");
  await choose(id);
  const expected = records.map(({id, content, at}) => ({id, content, at}));
  assert.deepEqual(await displayed(), expected.slice(-50));
  await runSecond("selectConversation(" + JSON.stringify(other) + ").then(()=>true)");
  await wait(secondTab, "activeConversationId === " + JSON.stringify(other) + " && !historyLoading", "second tab chat selection");
  await page.send("Page.reload", {ignoreCache:true});
  await wait(page, "typeof historyLoadToken !== \"undefined\" && historyLoadToken > 0 && !historyLoading && activeConversationId === " + JSON.stringify(id), "first tab chat after the other tab changed selection");
  assert.equal(await runSecond("activeConversationId"), other, "the other tab should keep its independent selection");
  assert.deepEqual(await displayed(), expected.slice(-50));
  console.log("Verified a refresh keeps its chat when another tab selects a different conversation.");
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

  // Lose the reply after the real server saved it, then interrupt the
  // transcript read as well. A retry must fetch only the saved result.
  await choose(id);
  await older();
  const previous = await displayed();
  const question = "What is 82 minus 19?";
  const interrupt = (question, mode) => run(`(() => {
    if (autoVoiceEnabled) voiceToggleBtn.click();
    const original = window.fetch;
    const probe = window.dropProbe = { sends: 0, reads: 0, mode: ${JSON.stringify(mode)}, original };
    window.fetch = async (url, options) => {
      if (url === "/api/chat/stream") {
        probe.sends++;
        const response = await original(url, options);
        await response.text();
        probe.saved = response.ok;
        throw new Error("Simulated dropped reply");
      }
      if (typeof url === "string" && url.startsWith("/api/history?") && !url.includes("activity=")) {
        probe.reads++;
        if (probe.mode === "offline") {
          // A successful HTTP response with an incomplete body must not
          // reset the retry count or release the composer.
          if (probe.reads === 2) return Response.json(null);
          if (probe.reads === 3) return Response.json({ messages: [] });
          throw new Error("Simulated history outage");
        }
        if (probe.mode === "late") {
          window.fetch = original;
          const result = await original(url, options);
          await new Promise(resolve => probe.release = resolve);
          return result;
        }
      }
      return original(url, options);
    };
    input.value = ${JSON.stringify(question)};
    sendBtn.click();
    return true;
  })()`);
  await interrupt(question, "offline");
  await wait(page, 'dropProbe.saved && !historyLoading && document.querySelector("#chat-work-notice button") !== null', "the recovery retry button");
  assert.equal(await run("dropProbe.reads"), 3);
  assert.equal(await run("sendBtn.disabled && deviceRunBtn.disabled"), true);
  await run('dropProbe.mode = "online"; document.querySelector("#chat-work-notice button").click(); true');
  await wait(page, '!historyLoading && !sendBtn.disabled && !document.getElementById("history-load-error") && !document.getElementById("chat-work-notice")', "a read-only retry");
  const after = await displayed();
  const saved = await run('window.fetch = dropProbe.original; fetch("/api/history?conversationId="+encodeURIComponent(activeConversationId)).then(r=>r.json()).then(d=>d.messages.slice(-2))');
  assert.equal(await run("dropProbe.sends"), 1, "a lost response must not cause an extra submission");
  assert.equal(await run("dropProbe.reads"), 4);
  assert.equal(await run("deviceRunBtn.disabled"), false);
  assert.deepEqual(saved.map(m=>m.content), [question, "63"]);
  const pair = saved.map(({id,content,at}) => ({id,content,at}));
  assert.deepEqual(after.slice(-2), pair, "a retrieved answer belongs after its question at the end of the chat");
  assert.deepEqual(after.slice(0,-2), previous);
  await older();
  assert.deepEqual(await displayed(), [...expected, ...pair]);
  console.log("Recovered one interrupted turn with its position, timestamps and older-page cursor intact.");

  // A new request with identical text has its own ID. Hold the saved
  // response across a chat switch, then reopen its original conversation.
  await interrupt(question, "late");
  await wait(page, "typeof dropProbe.release === 'function'", "a delayed recovered reply");
  await choose(other);
  await run("dropProbe.release(); new Promise(resolve=>setTimeout(()=>resolve(true),0))");
  assert.equal(await run("dropProbe.sends"), 1);
  assert.equal(await run("sendBtn.disabled || deviceRunBtn.disabled || Boolean(chatWorkWatch)"), false);
  assert.deepEqual(await displayed(), initial);
  await choose(id);
  const latest = (await displayed()).slice(-4);
  assert.deepEqual(latest.slice(0,2), pair);
  assert.deepEqual(latest.map(m => m.content), [question, "63", question, "63"]);
  assert.equal(new Set(latest.map(m => m.id)).size, 4);
  console.log("Kept two identical questions distinct and discarded the late result after a chat switch.");

  // A slow upload may reach the server only after the user has already
  // returned to its chat and history reported no work in progress.
  const holdSubmission = async (route, reject = false) => {
    await run(`(() => {
      const original = window.fetch;
      const probe = window.latePost = { original, sends: 0 };
      window.fetch = async (url, options) => {
        if (url !== ${JSON.stringify(route)}) return original(url, options);
        probe.sends++;
        await new Promise(resolve => { probe.release = resolve; });
        const response = ${reject} ? Response.json({ code: "CHAT_BUSY", error: "Busy" }, { status: 409 })
          : await original(url, options);
        const copy = response.clone();
        copy.text().then(() => { probe.finished = true; });
        return response;
      };
      return true;
    })()`);
  };
  await holdSubmission("/api/chat/stream");
  await run('input.value = "What is 37 plus 58?"; sendBtn.click(); true');
  await wait(page, 'typeof latePost.release === "function"', "the pending message");
  await choose(other);
  assert.equal(await run("sendBtn.disabled || deviceRunBtn.disabled || Boolean(chatWorkWatch)"), false);
  assert.deepEqual(await displayed(), initial);
  await choose(id);
  // Keep the upload pending past the first scheduled activity check.
  await new Promise(resolve => setTimeout(resolve, 1150));
  const locked = await run("sendBtn.disabled && deviceRunBtn.disabled");
  const progressVisible = await visibleInChat("#chat-work-notice");
  await run("latePost.release(); true");
  await wait(page, "latePost.finished && !historyLoading && !sendBtn.disabled && !deviceRunBtn.disabled", "the late calculation");
  const result = await run('window.fetch = latePost.original; fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r=>r.json()).then(d=>d.messages.slice(-2))');
  assert.deepEqual(result.map(m=>m.content), ["What is 37 plus 58?", "95"]);
  assert.deepEqual((await displayed()).slice(-2), result.map(({id,content,at}) => ({id,content,at})),
    "the visible chat must catch up with the request that arrived after the history read");
  assert.equal(locked, true, "a returning chat must not allow duplicate sends before the server sees the request");
  assert.equal(progressVisible, true, "progress must remain visible below the restored history");
  assert.equal(await run("latePost.sends"), 1);
  console.log("Recovered a late submission across a round trip between two chats, once, with its saved IDs and times.");

  // Reject the submission only after the user has left the original chat.
  // The first draft must survive alongside newer work without being replayed.
  for (const route of ["/api/chat/consensus", "/api/chat/stream"]) {
    await holdSubmission(route, true);
    await run(`
      isConsensusModeActive = ${route.endsWith("/consensus")};
      input.value = "Review the source";
      pendingAttachedFiles = [{ kind: "document", name: "review.txt", rawText: "local review" }];
      sendBtn.click();
      input.value = "New text";
      isConsensusModeActive = false;
      true`);
    await wait(page, 'typeof latePost.release === "function"', "the pending attachment");
    await choose(other);
    await run("latePost.release(); true");
    await wait(page, "latePost.finished", "the late busy response");
    assert.equal(await run("input.value"), "Draft for the other chat");
    assert.equal(await run('!!document.querySelector(".unsent-draft") || sendBtn.disabled || !!pendingAttachedFiles.length'), false);
    await choose(id);
    assert.equal(await run("input.value"), "New text");
    assert.equal(await run('document.querySelectorAll(".unsent-draft").length'), 1, route + " lost the rejected draft");
    assert.equal(await visibleInChat(".unsent-draft button"), true, "restore must be in view");
    await run('input.value = ""; document.querySelector(".unsent-draft button").click(); true');
    assert.deepEqual(await run("[input.value, pendingAttachedFiles[0]?.name, pendingAttachedFiles[0]?.rawText]"),
      ["Review the source", "review.txt", "local review"]);
    assert.equal(await run("latePost.sends"), 1);
    await run('window.fetch = latePost.original; input.value = ""; pendingAttachedFiles = []; renderFileChips(); true');
  }
  console.log("Recovered late busy drafts and files for Council and streaming chat without overwriting another draft or sending again.");

  await holdSubmission("/api/device/command", true);
  await run('deviceInstruction.value = "list running apps"; void executeDeviceInstruction(deviceInstruction.value); true');
  await wait(page, 'typeof latePost.release === "function"', "the pending device command");
  await choose(other);
  await run("latePost.release(); true");
  await wait(page, "latePost.finished", "the busy device response");
  assert.equal(await run('deviceInstruction.value || !!document.querySelector(".unsent-draft") || deviceRunBtn.disabled'), false);
  await choose(id);
  assert.equal(await run('document.querySelectorAll(".unsent-draft").length'), 1, "lost the rejected device instruction");
  assert.equal(await visibleInChat(".unsent-draft button"), true, "review must be in view");
  await run('deviceInstruction.value = "Another command"; document.querySelector(".unsent-draft button").click(); true');
  assert.equal(await run("deviceInstruction.value"), "Another command");
  await run('deviceInstruction.value = ""; true');
  await run('document.querySelector(".unsent-draft button").click(); true');
  assert.deepEqual(await run('[input.value, deviceInstruction.value, latePost.sends]'), ["", "list running apps", 1]);
  assert.equal(await run("deviceOverlay.hidden"), false);
  await run('window.fetch = latePost.original; deviceInstruction.value = ""; closeDevicePanel(); true');
  console.log("Restored a rejected command only to Device Control in its original chat without running it.");

  // A stalled connection neither closes nor rejects. Save a real calculation
  // first, then simulate a browser receiving only part of the reply, or all
  // events but no EOF. Advance only the long reply deadline in this profile.
  for (const [mode, prompt, answer] of [
    ["partial", "What is 25 plus 16?", "41"],
    ["final", "What is 40 plus 12?", "52"],
  ]) {
    await run(`(() => {
      const original = window.fetch;
      const timer = window.setTimeout;
      const probe = window.silentReply = { sends: 0, original, timer };
      window.setTimeout = (fn, ms, ...args) =>
        timer(fn, probe.saved && fn.name === "expireChatReply" ? 350 : ms, ...args);
      window.fetch = async (url, options) => {
        if (url !== "/api/chat/stream") return original(url, options);
        probe.sends++;
        const response = await original(url, options);
        const events = await response.text();
        if (!response.ok || !events.includes("event: done")) throw new Error("Calculation failed");
        probe.saved = true;
        return new Response(new ReadableStream({
          start(controller) {
            const chunk = ${mode === "final"} ? events : 'event: token\\ndata: {"content":"unfinished"}\\n\\n';
            controller.enqueue(new TextEncoder().encode(chunk));
            options.signal?.addEventListener("abort", () => {
              probe.aborted = true;
              controller.error(options.signal.reason);
            }, { once: true });
          },
        }));
      };
      input.value = ${JSON.stringify(prompt)};
      sendBtn.click();
      return true;
    })()`);
    await wait(page, "silentReply.saved", "the stored calculation");
    await wait(page, "!sendBtn.disabled && !deviceRunBtn.disabled && !historyLoading", "release after a " + mode + " reply stall", 8000);
    assert.equal(await run("silentReply.sends"), 1);
    assert.equal(await run("silentReply.aborted"), true);
    const tail = await run(`window.setTimeout = silentReply.timer; window.fetch = silentReply.original;
      fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r=>r.json()).then(d=>d.messages.slice(-2))`);
    assert.deepEqual(tail.map(m => m.content), [prompt, answer]);
    assert.deepEqual((await displayed()).slice(-2), tail.map(({id,content,at}) => ({id,content,at})));
    assert.equal(await run('document.getElementById("chat-window").innerText.includes("unfinished")'), false);
    if (mode === "final") {
      assert.equal(await run('Array.from(document.getElementById("chat-window").querySelectorAll(".msg")).at(-1).dataset.downloadText'), answer);
    }
    console.log("Verified one submission, saved response and unlocked chat after a stalled " + mode + " reply.");
  }
};
