"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");

// Use only the loopback test server. Never overwrite the normal PC pairing.
async function startReadOnlyPc(browser, base, dataDir) {
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const pair = await browser.evaluate(`fetch("/api/desktop-companion/pair", {method:"POST"}).then(r=>r.json())`);
  assert.ok(pair.pairToken && pair.command && pair.sessionId);
  return spawn(process.execPath, [
    "--require", require.resolve("../tests/helpers/systemInfoOnly.cjs"),
    require.resolve("../desktop-companion/agent"), base, pair.sessionId, pair.pairToken, pair.command.split(" ").at(-1),
  ], {
    windowsHide: true, stdio: "ignore",
    env: { ...process.env, SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART: "1",
      SIA_DESKTOP_COMPANION_STATE_PATH: path.join(dataDir, "owner-pc-test.json") },
  });
}

// Real Windows speech and device handlers, simulated Google identity.
module.exports = async function smokeOwnerPc(browser, base, dataDir, wait, stop) {
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const run = expr => browser.evaluate(expr);
  await wait(browser, "activeConversationId && !newChatBtn.disabled", "chat restoration");
  const previous = await run("activeConversationId");
  await run("newChatBtn.click(); true");
  const id = await wait(browser, `!newChatBtn.disabled && activeConversationId !== ${JSON.stringify(previous)} && activeConversationId`, "new owner conversation");
  await run(`if (autoVoiceEnabled) voiceToggleBtn.click();
    dictationSource.value = "pc"; dictationSource.dispatchEvent(new Event("change")); true`);
  const child = await startReadOnlyPc(browser, base, dataDir);
  try {
    await wait(browser, `fetch("/api/desktop-companion/status").then(r=>r.json()).then(x=>x.connected)`, "paired Windows agent");
    const requests = [];
    let transcriptionId, taskId, taskStart, taskMs;
    browser.on("Network.requestWillBeSent", ({request, requestId, timestamp}) => {
      const route = new URL(request.url).pathname;
      if (route === "/api/voice/transcribe/pc") transcriptionId = requestId;
      if (route === "/api/chat/stream") {
        taskId = requestId;
        taskStart = timestamp;
      }
      if (route.startsWith("/api/voice/") || route === "/api/chat/stream") requests.push(route);
    });
    browser.on("Network.loadingFinished", ({requestId, timestamp}) => {
      if (requestId === taskId) taskMs = Math.round((timestamp - taskStart) * 1000);
    });
    await run(`const originalFetch = window.fetch;
      const recorderStart = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function() {
        this.addEventListener("stop", () => { window.recordingEndedAt = performance.now(); }, {once:true});
        return recorderStart.apply(this, arguments);
      };
      window.fetch = function(url, opts) {
        if (url === "/api/voice/prepare-pc") {
          window.readinessProbe = { state: activeVoiceCapture?.recorder?.state, empty: opts?.body == null, at: performance.now() };
          return originalFetch.apply(this, arguments).then(response => {
            window.readinessProbe.readyAt = performance.now();
            return response;
          });
        }
        if (url === "/api/voice/transcribe/pc") {
          window.pcmSentAt = performance.now();
          return originalFetch.apply(this, arguments).then(response => {
            window.transcribedAt = performance.now();
            return response;
          });
        }
        return originalFetch.apply(this, arguments);
      };
      window.micClickedAt=Date.now(); micBtn.click(); window.captureTest=activeVoiceCapture; true`);
    await wait(browser, "Boolean(activeVoiceCapture || micBtn.disabled)", "owner microphone");
    await wait(browser, "!activeVoiceCapture && !sendBtn.disabled", "Windows speech and owner task", 180000);
    const history = `fetch("/api/history?conversationId="+encodeURIComponent(${JSON.stringify(id)})).then(r=>r.json()).then(x=>x.messages)`;
    if (transcriptionId) {
      const body = await browser.send("Network.getResponseBody", {requestId: transcriptionId});
      const result = JSON.parse(body.base64Encoded ? Buffer.from(body.body, "base64").toString() : body.body);
      assert.equal(result.provider, "windows");
      assert.equal(result.text?.toLowerCase(), "show system information");
      assert.equal(typeof result.needsReview, "boolean");
      const recovered = await run("chatWindow.innerText.includes('I recovered speech the meter missed')");
      const probe = await run("window.readinessProbe");
      assert.equal(probe.empty, true);
      const timing = await run("({ end: window.recordingEndedAt, sent: window.pcmSentAt, result: window.transcribedAt })");
      assert.ok(Number.isFinite(timing.end) && timing.sent >= timing.end && timing.sent >= probe.readyAt);
      assert.ok(timing.result >= timing.sent);
      console.log("PC voice timings (ms)", {
        readiness: Math.round(probe.readyAt - probe.at),
        stopToUpload: Math.round(timing.sent - timing.end),
        uploadToResponse: Math.round(timing.result - timing.sent),
      });
      if (!recovered) {
        assert.equal(probe.state, "recording");
      }
      if (result.needsReview || recovered) {
        // Exercise the actual review flow only for this exact read-only
        // fixture, with no prior submission. Never retry a dispatched task.
        assert.equal(await run("input.value"), result.text);
        assert.match(await run("chatWindow.innerText"), /Windows was unsure|I recovered speech the meter missed/);
        assert.deepEqual(await run(history), []);
        assert.deepEqual(requests, ["/api/voice/prepare-pc", "/api/voice/transcribe/pc"]);
        await run("sendBtn.click(); true");
        await wait(browser, "!sendBtn.disabled && chatWindow.innerText.includes('MiB RAM')", "reviewed owner task", 60000);
        console.log(recovered ? "The meter missed the phrase and the browser recovered it." : "Windows requested review.",
          "Verified the exact fixture text and clicked Send in the test profile.");
      } else {
        console.log("Windows returned a confident transcript. Checking automatic submission.");
      }
    }
    const messages = await run(history);
    if (messages.length !== 2) {
      const trace = await run(`(() => {
        const c = window.captureTest;
        return { status: micBtn.title, words: input.value, reason: c?.stopReason,
          meterStartedAfterMs: c?.startedAt - window.micClickedAt, peak: c?.activity?.peak,
          speech: c?.speechStarted, bytes: c?.chunks?.map(x=>x.size) };
      })()`);
      assert.fail(JSON.stringify({ trace, requests, messageCount: messages.length }));
    }
    assert.equal(messages[0].content.toLowerCase(), "show system information");
    assert.ok(messages[1].content.includes(os.cpus().length + " logical processors"), messages[1].content);
    assert.ok(messages[1].content.includes(Math.round(os.totalmem()/1048576) + " MiB RAM"));
    await run("window.beforePcReload = true; true");
    await browser.send("Page.reload", {ignoreCache:true});
    await wait(browser, `!window.beforePcReload && document.getElementById("chat-window")?.innerText.includes("MiB RAM")`, "saved device response");
    assert.equal(await run("activeConversationId"), id);
    assert.deepEqual(await run(history), messages);
    assert.deepEqual(requests, ["/api/voice/prepare-pc", "/api/voice/transcribe/pc", "/api/chat/stream"]);
    assert.ok(Number.isFinite(taskMs) && taskMs >= 0, "Missing completed device task stream");
    console.log("System information request through final stream response (ms)", taskMs);
    console.log("Generated speech reached the Windows agent once. CPU and RAM matched this PC and both messages survived reload.");
  } finally { await stop(child); }
};

module.exports.startReadOnlyPc = startReadOnlyPc;
