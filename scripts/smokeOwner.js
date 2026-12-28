"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const WebSocket = require("ws");

// Exercise the actual chat composer, signed-in endpoints and browser bridge.
// Only a loopback test socket receives these requests. No WhatsApp account.
async function checkMessaging(browser, base, check) {
  const run = expr => browser.evaluate(expr);
  await check("activeConversationId && !sendBtn.disabled && window.restoreStarted", "owner chat restoring");
  await run("if (autoVoiceEnabled) voiceToggleBtn.click(); true");
  const enter = async (message, duringRestore = false) => {
    await run("input.value=" + JSON.stringify(message) + "; input.dispatchEvent(new Event('input')); sendBtn.click(); true");
    if (duringRestore) {
      await run("window.releaseList(); true");
      await check("historyLoadToken > 0 && !historyLoading", "saved chat loaded during first send");
      await run("window.releaseStream(); true");
    }
    await check("!sendBtn.disabled && !input.value", "owner command response");
    return run("chatWindow.innerText");
  };
  const offline = await enter("Message Lee Hey, are you free?", true);
  assert.match(offline, /no browser or Android companion is connected/i);
  assert.doesNotMatch(offline, /internal error/i);
  const pair = await run('fetch("/api/browser-companion/pair",{method:"POST"}).then(r=>r.json())');
  const url = new URL("/ws/browser", base);
  url.protocol = "ws:";
  url.searchParams.set("sessionId", pair.sessionId);
  url.searchParams.set("pairToken", pair.pairToken);
  const socket = new WebSocket(url);
  const commands = [];
  socket.on("message", raw => {
    const {id,type,params} = JSON.parse(raw);
    if (!id) return;
    commands.push([type,params]);
    const result = type === "resolve_whatsapp_contact" ? {contact:"Test Person", available:true}
      : {sent:true, verified:true, reusedTab:true};
    socket.send(JSON.stringify({id,ok:true,result}));
  });
  try {
    await once(socket, "open");
    const result = await enter("Message Test Person Hi bro how you're doing?");
    assert.match(result, /Confirmed the WhatsApp message to Test Person was sent/i);
    assert.doesNotMatch(result, /internal error/i);
    // The same recovery path runs after a lost Live Voice response. It
    // must merge history without duplicating previously streamed replies.
    await run("watchChatWork(activeConversationId, historyGeneration, true); true");
    await check("!chatWorkWatch && !historyLoading && !sendBtn.disabled", "original chat recovered");
    const compareWithHistory = async (count) => {
      const rows = await run(`(async () => {
        const {messages} = await fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r => r.json());
        return { saved: messages.map(m => m.id),
          shown: [...chatWindow.querySelectorAll(".msg")].map(m => m.dataset.messageId || "missing") };
      })()`);
      assert.equal(rows.saved.length, count, "unexpected number of stored messages");
      assert.equal(rows.shown.length, count, "recovery added extra chat bubbles");
      assert.deepEqual(rows.shown, rows.saved, "displayed message order must match saved history");
    };
    await compareWithHistory(4);
    // Let the server save a real response from the loopback companion,
    // then drop it. Recovery must only read, never submit the task again.
    await run(`(() => {
      const original = window.fetch;
      window.streamAttempts = 0;
      window.fetch = async (url, ...args) => {
        if (url !== "/api/chat/stream") return original(url, ...args);
        window.streamAttempts++;
        const response = await original(url, ...args);
        await response.text();
        throw new Error("Synthetic lost stream");
      };
      return true;
    })()`);
    const recovered = await enter("Message Test Person: Second check");
    assert.equal(await run("window.streamAttempts"), 1);
    assert.doesNotMatch(recovered, /Synthetic lost stream|network connection error|internal error/i);
    await compareWithHistory(6);
    // An identical command with no saved reply must not borrow the last
    // confirmation. Do not forward this request to the local server.
    await run(`(() => {
      const original = window.fetch;
      window.fetch = (url, ...args) => url === "/api/chat/stream"
        ? Promise.resolve(new Response("")) : original(url, ...args);
      return true;
    })()`);
    const unsaved = await enter("Message Test Person: Second check");
    assert.match(unsaved, /before SIA confirmed the result/i);
    assert.equal((unsaved.match(/Confirmed the WhatsApp message to Test Person was sent/ig) || []).length, 2);
    assert.equal(await run("chatWindow.querySelectorAll('.msg').length"), 8);
    await run("window.beforeSendReload=true; true");
    await browser.send("Page.reload", {ignoreCache:true});
    await check("!window.beforeSendReload && document.getElementById('chat-window')?.innerText.includes('message to Test Person was sent')", "restore WhatsApp result");
    await compareWithHistory(6);
    await run(`(() => {
      if (autoVoiceEnabled) voiceToggleBtn.click();
      speakDeviceReply = () => {};
      const original = window.fetch;
      window.deviceAttempts = 0;
      window.fetch = async (url, ...args) => {
        if (url !== "/api/device/command") return original(url, ...args);
        window.deviceAttempts++;
        const response = await original(url, ...args);
        await response.text();
        throw new Error("Synthetic lost device reply");
      };
      document.getElementById("device-control-btn").click();
      deviceInstruction.value = "Message Test Person: Device test";
      deviceRunBtn.click();
      return true;
    })()`);
    await check("window.deviceAttempts && !deviceRunBtn.disabled && !chatWorkWatch && !historyLoading", "Device Control recovered");
    assert.equal(await run("window.deviceAttempts"), 1);
    assert.match(await run("deviceLog.innerText"), /Recovered the saved reply[\s\S]*Confirmed the WhatsApp message to Test Person was sent/i);
    await compareWithHistory(8);
    await run("document.getElementById('device-close-btn').click(); true");
    assert.deepEqual(commands, [
      ["resolve_whatsapp_contact", {candidates:["Test Person"]}],
      ["send_whatsapp", {to:"Test Person",message:"Hi bro how you're doing?"}],
      ["resolve_whatsapp_contact", {candidates:["Test Person"]}],
      ["send_whatsapp", {to:"Test Person",message:"Second check"}],
      ["resolve_whatsapp_contact", {candidates:["Test Person"]}],
      ["send_whatsapp", {to:"Test Person",message:"Device test"}],
    ]);
    console.log("Recovered chat and device replies without replay. Each of three simulated actions ran once. All eight messages matched saved history.");
  } finally { socket.terminate(); }
}

// The identity provider and server verification fixture run on loopback only.
module.exports = async function smokeOwner(browser, base, wait, checkWorkspace, promoteFixture) {
  if (new URL(base).hostname !== "127.0.0.1") throw new Error("Use the isolated browser server.");
  const js = `
    let options;
    window.google = { accounts: { id: {
      initialize(value) { options = value; },
      renderButton(node, settings) {
        window.renderWidth = settings.width;
        const btn = document.createElement("button");
        btn.textContent = "Continue with simulated Google";
        btn.id = "choose";
        btn.onclick = () => options.callback({credential: "test-identity|" + options.nonce + "|" + window.testAccount});
        node.append(btn);
      }
    } } };`;
  browser.on("Fetch.requestPaused", ({requestId}) => {
    browser.send("Fetch.fulfillRequest", { requestId, responseCode: 200,
      responseHeaders: [{name: "Content-Type", value: "application/javascript"}],
      body: Buffer.from(js).toString("base64"),
    }).catch(() => {});
  });
  await browser.send("Fetch.enable", {patterns: [{urlPattern:"https://accounts.google.com/gsi/client*"}]});
  await browser.send("Emulation.setDeviceMetricsOverride", {width:360,height:740,deviceScaleFactor:1,mobile:true});
  const check = async (expr, label) => {
    try { return await wait(browser, expr, label, 45000); }
    catch (error) {
      const state = await browser.evaluate(`({ path:location.pathname, ready:document.readyState,
        status:document.querySelector('#status')?.textContent,
        signout:document.querySelector('#owner-signout')?.textContent,
        signedOut:!!document.querySelector('#google-button'), hidden:document.body.hidden,
        sendDisabled:document.querySelector('#send-btn')?.disabled,
        waiting:document.querySelector('.stream-route-chip .model-name')?.textContent })`);
      throw new Error(error.message + " " + JSON.stringify(state));
    }
  };
  const run = expr => browser.evaluate(expr);
  await browser.send("Page.navigate", {url:base + "/member.html"});
  await check("document.querySelector('#choose') && location.pathname === '/'", "private Google landing page");
  assert.equal(await run("document.documentElement.scrollWidth<=innerWidth && window.renderWidth>200"), true);
  assert.equal(await run("!!document.querySelector('input[type=password], #member-form, #signup-mode, #member, #app-root')"), false);
  assert.match(await run("document.querySelector('main .subtitle').textContent"), /authorized for this private Sia workspace/i);

  await run("window.testAccount='another';document.querySelector('#choose').click();true");
  await check("document.querySelector('#retry')?.hidden===false && /does not have access/i.test(document.querySelector('#status').textContent)", "non-owner Google denial");
  assert.equal(await run("location.pathname==='/' && !document.querySelector('#app-root')"), true);

  await run("document.querySelector('#retry').click();true");
  await check("document.querySelector('#choose')", "fresh sign-in prompt");
  if (!checkWorkspace) {
    await run("window.testAccount='invited';document.querySelector('#remember').click();document.querySelector('#choose').click();true");
    await check("document.querySelector('#workspace')?.hidden===false", "private invited chat");
    assert.equal(await run("location.pathname==='/' && !document.getElementById('app-root') && !document.querySelector('#device-control-btn')"), true);
    assert.equal(await run("document.documentElement.scrollWidth<=innerWidth && document.getElementById('member-support').hidden"), true);
    await run("document.querySelector('#message').value='Private fixture'; document.querySelector('#send').click();true");
    await check("document.querySelector('.turn.assistant')?.innerText.includes('Fixture reply to Private fixture')", "private chat reply");
    await run("window.oldInvitePage=true; true");
    await browser.send("Page.reload", {ignoreCache:true});
    await check("!window.oldInvitePage && document.querySelector('.turn.assistant')?.innerText.includes('Fixture reply to Private fixture')", "private chat after reload");
    await run("document.getElementById('profile').click(); document.getElementById('signout').click(); true");
    await check("document.querySelector('#choose')", "invited sign-out");
    console.log("The invited test account signed in, saved one private chat, recovered it on reload and signed out.");
  }
  await promoteFixture();
  if (!checkWorkspace) {
    await run("window.testAccount='invited';document.querySelector('#choose').click();true");
    await check("document.getElementById('owner-signout')?.hidden===false && document.getElementById('device-control-btn') && !document.getElementById('member')", "second owner workspace");
    assert.equal(await run("fetch('/api/accounts/current').then(r=>r.json()).then(r=>r.role)"), "owner");
    await run("window.oldOwnerPage=true;true");
    await browser.send("Page.reload", {ignoreCache:true});
    await check("!window.oldOwnerPage && document.getElementById('owner-signout')?.hidden===false", "second owner after reload");
    await run("document.querySelector('#owner-signout').click();true");
    await check("document.querySelector('#choose') && !document.getElementById('app-root')", "second owner sign-out");
    console.log("The promoted test account opened the owner workspace, refreshed and signed out.");
  }
  const identity = checkWorkspace ? "invited" : "selected";
  await run("window.testAccount=" + JSON.stringify(identity) + ";document.querySelector('#remember').click();document.querySelector('#choose').click();true");
  await check("document.getElementById('owner-signout')?.hidden===false && document.querySelector('#message-input')", "main Sia owner workspace");
  assert.equal(await run("document.getElementById('accounts-btn').hidden && !document.getElementById('member')"), true);
  assert.equal(await run("document.documentElement.scrollWidth<=innerWidth"), true);

  await browser.send("Emulation.clearDeviceMetricsOverride");
  // Reproduce an immediate send during startup. Control only the order of
  // the two local requests, leaving their actual responses intact.
  const gates = !checkWorkspace && await browser.send("Page.addScriptToEvaluateOnNewDocument", {source: `
    (() => {
      const request = window.fetch.bind(window);
      const list = new Promise(resolve => window.releaseList = resolve);
      const stream = new Promise(resolve => window.releaseStream = resolve);
      window.fetch = async (url, ...args) => {
        if (url === "/api/conversations") { window.restoreStarted = true; await list; }
        if (url === "/api/chat/stream") await stream;
        return request(url, ...args);
      };
    })();
  `});
  await run("window.previousPage=true; true");
  await browser.send("Page.reload",{ignoreCache:true});
  await check("!window.previousPage && document.getElementById('owner-signout')?.hidden===false", "owner workspace restored");
  if (gates) await browser.send("Page.removeScriptToEvaluateOnNewDocument", {identifier:gates.identifier});
  if (checkWorkspace) await checkWorkspace();
  else await checkMessaging(browser, base, check);
  await run("document.querySelector('#owner-signout').click();true");
  await check("document.querySelector('#choose') && !document.getElementById('app-root')", "owner sign-out");
  console.log("Passed unlisted Google denial, mobile layout, owner workspace, refresh and logout.");
};
