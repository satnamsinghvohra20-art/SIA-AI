"use strict";

const assert = require("node:assert/strict");

// The identity provider and server verification fixture run on loopback only.
module.exports = async function smokeOwner(browser, base, wait) {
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
        signedOut:!!document.querySelector('#google-button'), hidden:document.body.hidden })`);
      throw new Error(error.message + " " + JSON.stringify(state));
    }
  };
  const run = expr => browser.evaluate(expr);
  await browser.send("Page.navigate", {url:base + "/member.html"});
  await check("document.querySelector('#choose') && location.pathname === '/'", "Google-only landing page");
  assert.equal(await run("document.documentElement.scrollWidth<=innerWidth && window.renderWidth>200"), true);
  assert.equal(await run("!!document.querySelector('input[type=password], #member-form, #signup-mode, #app-root')"), false);
  await run("window.testAccount='another';document.querySelector('#choose').click();true");
  await check("document.querySelector('#workspace')?.hidden===false", "member chat");
  await run("document.getElementById('ideas').click(); document.querySelector('.prompt-list button').click(); true");
  assert.equal(await run("document.getElementById('message').value.length > 10 && !document.querySelector('.turn')"), true);
  assert.equal(await run("!document.querySelector('#app-root') && document.documentElement.scrollWidth<=innerWidth"), true);
  await run("document.querySelector('#message').value='Hello';document.querySelector('#send-form').requestSubmit();true");
  await check("document.querySelector('#messages')?.textContent.includes('Fixture reply to Hello')", "member reply");
  await run("document.querySelector('#signout').click();true");
  await check("document.querySelector('#choose')", "fresh Google prompt");
  await run("window.testAccount='selected';document.querySelector('#remember').click();document.querySelector('#choose').click();true");
  await check("document.getElementById('owner-signout')?.hidden===false && document.querySelector('#message-input')", "main SIA workspace");
  assert.equal(await run("document.getElementById('accounts-btn').hidden && !document.getElementById('member')"), true);
  await browser.send("Emulation.clearDeviceMetricsOverride");
  await run("window.previousPage=true; true");
  await browser.send("Page.reload",{ignoreCache:true});
  await check("!window.previousPage && document.getElementById('owner-signout')?.hidden===false", "owner workspace restored");
  await run("document.querySelector('#owner-signout').click();true");
  await check("document.querySelector('#choose') && !document.getElementById('app-root')", "sign-out");
  console.log("Passed simulated Google owner flow, mobile layout, member chat, account switching, main workspace, refresh and logout.");
};
