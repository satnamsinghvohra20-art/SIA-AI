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
    await run("window.beforeSendReload=true; true");
    await browser.send("Page.reload", {ignoreCache:true});
    await check("!window.beforeSendReload && document.getElementById('chat-window')?.innerText.includes('message to Test Person was sent')", "restore WhatsApp result");
    assert.deepEqual(commands, [
      ["resolve_whatsapp_contact", {candidates:["Test Person"]}],
      ["send_whatsapp", {to:"Test Person",message:"Hi bro how you're doing?"}],
    ]);
    console.log("Chat identified a missing companion, then sent once to a simulated contact and restored the result on reload.");
  } finally { socket.terminate(); }
}

// The identity provider and server verification fixture run on loopback only.
module.exports = async function smokeOwner(browser, base, wait, checkWorkspace) {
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
  await check("document.querySelector('#choose') && location.pathname === '/'", "owner-only Google landing page");
  assert.equal(await run("document.documentElement.scrollWidth<=innerWidth && window.renderWidth>200"), true);
  assert.equal(await run("!!document.querySelector('input[type=password], #member-form, #signup-mode, #member, #app-root')"), false);
  assert.match(await run("document.querySelector('main .subtitle').textContent"), /authorized for this private Sia workspace/i);

  await run("window.testAccount='another';document.querySelector('#choose').click();true");
  await check("document.querySelector('#retry')?.hidden===false && /does not have access/i.test(document.querySelector('#status').textContent)", "non-owner Google denial");
  assert.equal(await run("location.pathname==='/' && !document.querySelector('#app-root')"), true);

  await run("document.querySelector('#retry').click();true");
  await check("document.querySelector('#choose')", "fresh owner sign-in prompt");
  await run("window.testAccount='selected';document.querySelector('#remember').click();document.querySelector('#choose').click();true");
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
  console.log("Passed owner-only Google denial, mobile layout, owner workspace, refresh and logout.");
};
