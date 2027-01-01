// Run with a browser supporting unpacked test extensions in a disposable profile.
// No changes to installed extensions, live SIA accounts or personal browser data.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const alice = "https://www.gutenberg.org/ebooks/11";
const pride = "https://www.gutenberg.org/ebooks/1342";
const read = "read the title of the current browser page";
const sites = process.argv.includes("--matrix") ? [
  ["https://www.iana.org/domains/reserved", /reserved domains/i],
  ["https://www.w3.org/TR/WCAG22/", /WCAG|accessibility guidelines/i],
  ["https://www.rfc-editor.org/rfc/rfc9110.html", /HTTP semantics/i],
  ["https://docs.python.org/3/library/itertools.html", /itertools/i],
  ["https://nodejs.org/api/fs.html", /file system/i],
  ["https://www.postgresql.org/docs/current/tutorial.html", /tutorial/i],
  ["https://www.sqlite.org/lang_select.html", /select/i],
  ["https://www.rust-lang.org/", /rust/i],
  ["https://go.dev/doc/tutorial/getting-started", /get(?:ting)? started with go/i],
  ["https://pypi.org/project/fastapi/", /fastapi/i],
  ["https://docs.github.com/en", /github docs/i],
  ["https://developer.mozilla.org/en-US/docs/Web/CSS", /CSS/i],
  ["https://en.wikipedia.org/wiki/Chandrayaan-3", /chandrayaan/i],
  ["https://en.wiktionary.org/wiki/resilience", /resilience/i],
  ["https://www.nobelprize.org/prizes/physics/1921/einstein/facts/", /einstein/i],
  ["https://science.nasa.gov/mars/", /mars/i],
  ["https://www.un.org/en/about-us", /about us/i],
  ["https://www.timeanddate.com/worldclock/india/mumbai", /mumbai/i],
  ["https://www.openstreetmap.org/", /openstreetmap/i],
  ["https://www.gnu.org/licenses/gpl-3.0.en.html", /general public license/i],
  ["https://git-scm.com/docs/git-status", /git.status/i],
  ["https://www.python.org/about/", /python/i],
] : [];

exports.prepare = async function prepare(root, origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const dir = path.join(root, "test-extension");
  const src = path.join(__dirname, "../browser-companion/edge");
  await fs.mkdir(dir);
  const manifest = JSON.parse(await fs.readFile(path.join(src, "manifest.json"), "utf8"));
  // Only substitute the temporary server for SIA and scope the fixture's
  // hosts to the public test pages. Keep the production scripts intact.
  manifest.content_scripts = [{ ...manifest.content_scripts[0], matches: ["http://127.0.0.1/*"] }];
  manifest.host_permissions = ["http://127.0.0.1/*", "https://www.gutenberg.org/*", ...sites.map(([url]) => new URL(url).origin + "/*")];
  if (sites.length) manifest.host_permissions.push("https://rust-lang.org/*"); // www redirects to the apex.
  if (process.argv.includes("--pc-voice")) manifest.host_permissions = ["http://127.0.0.1/*", "https://www.youtube.com/*"];
  if (process.argv.includes("--page-errors")) manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
  if (process.argv.includes("--mixed-task")) manifest.host_permissions = [
    "http://127.0.0.1/*", "http://localhost/*", "https://www.youtube.com/*", "https://en.wikipedia.org/*",
  ];
  delete manifest.optional_host_permissions;
  delete manifest.action;
  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  for (const file of ["sia-content.js", "background.js", "page-actions.js"]) {
    const code = await fs.readFile(path.join(src, file), "utf8");
    await fs.writeFile(path.join(dir, file), code.replaceAll("https://sia-production-b745073e.up.railway.app", origin));
  }
  return dir;
};

// Serve real response codes without depending on a public site rejecting a
// test browser. The fixture has a different host from SIA so its tab is reused.
async function checkPageErrors(submit, focusSia) {
  const visits = [];
  let streaming;
  const server = require("node:http").createServer((req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    visits.push(req.url);
    const code = { "/blocked": 403, "/unavailable": 503 }[req.url] || 200;
    res.writeHead(code, { "Content-Type": "text/html", "Cache-Control": "no-store" });
    if (req.url === "/stream") {
      // The title and body are visible before a long document finishes.
      streaming = res;
      res.write("<title>Streaming catalogue</title><body><p>First entry</p>" + " ".repeat(2048));
      return;
    }
    const pending = req.url === "/wait" || req.url === "/challenge";
    const clear = req.url === "/wait" ? '<script>setTimeout(() => document.title="Library catalogue", 800)</script>' : "";
    res.end("<title>" + (pending ? "Client Challenge" : "Library catalogue") + "</title><p>Public test page</p>" + clear);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const site = "http://localhost:" + server.address().port;
    if (process.argv.includes("--mixed-task")) {
      const failed = await submit("Show system information then open " + site + "/unavailable then " + read + " then open " + site + "/never");
      assert.equal(failed.status, "error", failed.answer);
      assert.match(failed.answer, /MiB RAM[\s\S]*HTTP 503[\s\S]*1\/4 steps.*2 not run/i);
      assert.deepEqual(visits, ["/unavailable"]);
      console.log("The PC step completed, the website failed, and both later actions were skipped.");
      await focusSia();
      return;
    }
    const blocked = await submit("Open " + site + "/blocked");
    assert.equal(blocked.status, "error", blocked.answer);
    assert.match(blocked.answer, /HTTP 403/);
    await focusSia();
    const unavailable = await submit("Open " + site + "/unavailable then " + read + " then open " + site + "/never");
    assert.equal(unavailable.status, "error", unavailable.answer);
    assert.match(unavailable.answer, /HTTP 503/);
    assert.match(unavailable.answer, /0\/3 steps.*2 not run/i);
    await focusSia();
    const challenge = await submit("Open " + site + "/challenge then " + read);
    assert.equal(challenge.status, "error", challenge.answer);
    assert.match(challenge.answer, /website verification/i);
    assert.match(challenge.answer, /0\/2 steps.*1 not run/i);
    await focusSia();
    const valid = await submit("Open " + site + "/wait then " + read);
    assert.equal(valid.status, "done", valid.answer);
    assert.match(valid.answer, /Library catalogue/);
    await focusSia();
    const early = await submit("Open " + site + "/stream then " + read);
    assert.equal(early.status, "done", early.answer);
    assert.match(early.answer, /Streaming catalogue/);
    assert.equal(streaming.destroyed, false);
    assert.equal(streaming.writableEnded, false);
    streaming.end("</body>");
    assert.deepEqual(visits, ["/blocked", "/unavailable", "/challenge", "/wait", "/stream"]);
    console.log("Read the visible title before the page finished streaming.");
    console.log("Stopped on HTTP 403, 503 and unresolved verification. Read the ready page without retrying or reloading.");
  } finally {
    if (streaming && !streaming.writableEnded) streaming.end();
    server.close();
    server.closeAllConnections();
  }
}

exports.check = async function check(page, wait, siaId, voiceBase) {
  const targets = async () => (await page.send("Target.getTargets")).targetInfos;
  await wait(page, 'fetch("/api/browser-companion/status").then(r=>r.json()).then(x=>x.connected)', "test companion pairing", 12000)
    .catch(async error => {
      const count = (await targets()).filter(t => t.type === "service_worker" && t.url.endsWith("/background.js")).length;
      throw new Error(error.message + ". Unpacked background workers found: " + count + ". Use a browser supporting --load-extension.");
    });
  console.log("Unpacked companion paired over WebSocket.");
  if (voiceBase) {
    let searchId;
    let expectedMessages = 0;
    return require("./smokePcVoice").checkPcVoice(page, wait, voiceBase, async surface => {
      await wait(page, "document.hidden", "YouTube to take focus after " + surface);
      const deadline = Date.now() + 15000;
      let tab;
      while (Date.now() < deadline) {
        const matches = (await targets()).filter(t => t.type === "page" && t.url.startsWith("https://www.youtube.com/"));
        assert.equal(matches.length, 1, "Each spoken request should use a single YouTube tab");
        tab = matches[0];
        if (/classical music.*YouTube/i.test(tab.title)) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      assert.equal(new URL(tab.url).pathname, "/results");
      assert.equal(new URL(tab.url).searchParams.get("search_query"), "classical music");
      assert.match(tab.title, /classical music.*YouTube/i);
      searchId ??= tab.targetId;
      assert.equal(tab.targetId, searchId);
      // A reused tab already has the expected title. Taking focus here can
      // interrupt the companion's active-tab check. Wait for this turn to
      // be saved before switching back, then check its answer in SIA.
      expectedMessages += 2;
      await wait(page, `fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId), {cache: "no-store"})
        .then(r => r.json()).then(data => data.inProgress === false && data.messages?.length === ${expectedMessages})`,
        "the saved " + surface + " search before returning to SIA");
      console.log(surface, "opened the expected search in the same YouTube tab:", tab.title);
      await page.send("Target.activateTarget", { targetId: siaId });
      await wait(page, "!document.hidden", "the original SIA tab");
    });
  }
  await page.evaluate('document.getElementById("device-control-btn").click(); true');
  let turns = 0;
  async function submit(instruction) {
    const previous = await page.evaluate("deviceCurrentTask?.taskId || null");
    await page.evaluate('deviceInstruction.value = ' + JSON.stringify(instruction) + '; deviceRunBtn.click(); true');
    const result = await wait(page, 'deviceCurrentTask?.taskId && deviceCurrentTask.taskId !== ' + JSON.stringify(previous)
      + ' && !deviceRunBtn.disabled && deviceCurrentTask.finalAnswer && ({status:deviceCurrentTask.status, answer:deviceCurrentTask.finalAnswer})',
    "a browser result for " + instruction, 45000);
    const messages = await history();
    turns++;
    assert.equal(messages.length, turns * 2, "Every device task must save its prompt and answer, starting in the empty default chat");
    assert.deepEqual(messages.slice(-2).map(m => m.content), [instruction, result.answer]);
    return result;
  }
  const history = () => page.evaluate('fetch("/api/history?conversationId="+encodeURIComponent(activeConversationId)).then(r=>r.json()).then(d=>d.messages)');
  const focusSia = () => page.send("Target.activateTarget", { targetId: siaId });
  async function verifyRestored() {
    const saved = await history();
    await focusSia();
    await page.evaluate("window.beforeReload = true");
    await page.send("Page.reload");
    await wait(page, '!window.beforeReload && typeof historyLoadToken !== "undefined" && historyLoadToken > 0 && !historyLoading', "history after reload");
    assert.deepEqual(await history(), saved);
    const displayed = await page.evaluate('[...chatWindow.querySelectorAll(".msg[data-message-id]")].map(el => [el.dataset.messageId,el.querySelector("time")?.dateTime])');
    assert.deepEqual(displayed, saved.map(m => [m.id, m.at]));
    console.log("Verified", turns, "saved task/reply pairs and timestamps after reload.");
  }
  if (process.argv.includes("--mixed-task")) {
    const os = require("node:os");
    await checkPageErrors(submit, focusSia);
    const terms = "how rainbows form";
    const task = "Show system information then calculate 82 minus 19 then open YouTube then search for " + terms + " then " + read;
    const switchSites = "Open Wikipedia then search for " + terms + " on YouTube then read the page title";
    let firstTab;
    for (const request of [task, "Search YouTube for " + terms + " then tell me the page title", switchSites]) {
      const result = await submit(request);
      assert.equal(result.status, "done", result.answer);
      if (request === task) {
        assert.ok(result.answer.includes(os.cpus().length + " logical processors"), result.answer);
        assert.ok(result.answer.includes(Math.round(os.totalmem()/1048576) + " MiB RAM"));
        assert.match(result.answer, /2\. 63[\s\S]*Completed 4 of 4 steps/);
      } else if (request === switchSites) {
        assert.match(result.answer, /Completed 3 of 3 steps/);
        const pages = (await targets()).filter(t => t.type === "page" && t.url.startsWith("https://"));
        const wiki = pages.filter(t => new URL(t.url).hostname.endsWith(".wikipedia.org"));
        assert.equal(wiki.length, 1, "Expected Wikipedia before the search. " + JSON.stringify({
          answer: result.answer, pages: pages.map(t => [t.title, t.url.split("?")[0]]),
        }));
        assert.equal(wiki[0].url, "https://en.wikipedia.org/wiki/Main_Page");
        assert.match(wiki[0].title, /Wikipedia/i);
        console.log("Confirmed Wikipedia opened separately with no search terms.");
      } else assert.match(result.answer, /Completed 2 of 2 steps/);
      const tabs = (await targets()).filter(t => t.type === "page" && t.url.startsWith("https://www.youtube.com/"));
      assert.equal(tabs.length, 1);
      const tab = tabs[0];
      firstTab ??= tab.targetId;
      assert.equal(tab.targetId, firstTab);
      assert.equal(new URL(tab.url).searchParams.get("search_query"), terms);
      assert.match(tab.title, /how rainbows form.*YouTube/i);
      assert.ok(result.answer.includes(tab.title), result.answer);
      console.log("Matched the actual results tab title and verified the exact search terms.", tab.title);
      await focusSia();
    }
    return verifyRestored();
  }
  if (process.argv.includes("--page-errors")) {
    await checkPageErrors(submit, focusSia);
    return verifyRestored();
  }
  const { targetId } = await page.send("Target.createTarget", { url: alice, newWindow: true });
  const deadline = Date.now() + 22000;
  while (Date.now() < deadline && !(await targets()).some(t => t.targetId === targetId && /Alice/i.test(t.title))) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok((await targets()).some(t => t.targetId === targetId && /Alice/i.test(t.title)), "Public book page did not load");
  await page.send("Target.activateTarget", { targetId: siaId });
  const result = await submit("Open " + alice + " then scroll down 2 then " + read + " then open " + pride + " then " + read);
  assert.equal(result.status, "done", result.answer);
  assert.match(result.answer, /Alice/i);
  assert.match(result.answer, /Pride and Prejudice/i);
  const books = (await targets()).filter(t => t.type === "page" && t.url.startsWith("https://www.gutenberg.org/"));
  assert.deepEqual(books.map(t => t.targetId), [targetId]);
  assert.equal(books[0].url, pride);
  console.log("Five steps passed across windows with one reused book tab.", result.answer);

  const fields = "read the title, author and language in the About this eBook table on the current browser page";
  const metadata = await submit("Open " + alice + "#bibrec then " + fields + " then open " + pride + "#bibrec then " + fields);
  assert.equal(metadata.status, "done", metadata.answer);
  assert.match(metadata.answer, /title: Alice's Adventures in Wonderland[\s\S]*author: Carroll, Lewis[\s\S]*language: English[\s\S]*title: Pride and Prejudice[\s\S]*author: Austen, Jane[\s\S]*language: English/i);
  const afterRead = (await targets()).filter(t => t.type === "page" && t.url.startsWith("https://www.gutenberg.org/"));
  assert.deepEqual(afterRead.map(t => t.targetId), [targetId]);
  assert.equal(afterRead[0].url, pride + "#bibrec");
  console.log("Verified six named fields from two different book tables in the same tab.", metadata.answer);

  const failures = [];
  for (const [url, expected] of sites) {
    await page.send("Target.activateTarget", { targetId: siaId });
    const res = await submit("Open " + url + " then " + read);
    const canonical = url === "https://www.rust-lang.org/" ? "https://rust-lang.org/" : url;
    const active = (await targets()).find(t => t.type === "page" && t.url.split("#")[0] === canonical);
    const normalize = text => text.replace(/\s+/g, " ").trim();
    if (res.status !== "done" || !active || !expected.test(active.title) || !normalize(res.answer).includes(normalize(active.title))) {
      failures.push(url);
      console.log("FAIL", url, res.answer.slice(0, 400), active?.title);
    } else console.log("PASS", url, active.title);
    if (active) await page.send("Target.closeTarget", { targetId: active.targetId });
  }
  await verifyRestored();
  assert.deepEqual(failures, []);
};
