"use strict";

const assert = require("node:assert/strict");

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
        signedOut:!!document.querySelector('#google-button'), hidden:document.body.hidden })`);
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
  await run("window.previousPage=true; true");
  await browser.send("Page.reload",{ignoreCache:true});
  await check("!window.previousPage && document.getElementById('owner-signout')?.hidden===false", "owner workspace restored");
  if (checkWorkspace) await checkWorkspace();
  await run("document.querySelector('#owner-signout').click();true");
  await check("document.querySelector('#choose') && !document.getElementById('app-root')", "owner sign-out");
  console.log("Passed owner-only Google denial, mobile layout, owner workspace, refresh and logout.");
};
