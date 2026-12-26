const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

// This check runs only against the isolated loopback test server. Both Google
// and model responses are local fixtures. No real Google session is used.
module.exports = async function checkAccounts(browser, base) {
  if (new URL(base).hostname !== "127.0.0.1") throw new Error("Expected isolated account test server");
  const evaluate = expression => browser.evaluate(expression);
  const wait = async (description, expression, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try { if (await evaluate("Boolean(" + expression + ")")) return; }
      catch (error) {
        if (!/context|navigation|target closed/i.test(error.message)) throw error;
      }
      await delay(100);
    }
    const state = await evaluate("({ path:location.pathname, notice:document.querySelector('#notice')?.textContent })");
    throw new Error("Timed out waiting for " + description + " " + JSON.stringify(state));
  };
  const click = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ").click(); true");
  const googleScript = [
    "let init;",
    "window.google = {accounts:{id:{initialize(settings){init=settings},renderButton(parent, options){",
    "window.buttonSettings = {ux:init.ux_mode, automatic:init.auto_select, buttonAutomatic:init.button_auto_select, text:options.text, hint:Boolean(init.login_hint)};",
    "const button = document.createElement('button');button.id = 'google-fixture';",
    "button.textContent='Simulate Google';button.onclick=()=>{const choose=document.createElement('button');choose.id='choose-demo';",
    "choose.textContent='Choose demo';choose.onclick=()=>init.callback({credential:'test-identity|'+init.nonce+'|demo'});parent.append(choose)};",
    "parent.append(button);}}}};",
  ].join("\n");
  browser.on("Fetch.requestPaused", ({ requestId }) => {
    browser.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/javascript" }],
      body: Buffer.from(googleScript).toString("base64"),
    }).catch(() => {});
  });
  await browser.send("Fetch.enable", { patterns: [{ urlPattern: "https://accounts.google.com/gsi/client*" }] });
  await wait("owner controls", "document.querySelector('#accounts-btn') && !document.querySelector('#accounts-btn').hidden");
  await click("#owner-signout");
  await wait("sign-in without Google", "document.querySelector('#policy')?.textContent === 'Instant member access'");
  assert.equal(await evaluate("document.getElementById('google-panel').hidden"), true);
  assert.equal(await evaluate("Boolean(window.google)"), false);
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate("document.querySelector('#remember-device').checked"), false);
  await click(".remember-choice");
  assert.equal(await evaluate("document.querySelector('#remember-device').checked"), true);
  for (const selector of ["#signup-mode", "#member-mode", "#owner-mode"]) {
    await click(selector);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, selector + " fits a phone screen");
    assert.equal(await evaluate("document.querySelector('#remember-device').checked"), selector !== "#owner-mode");
  }
  await browser.send("Emulation.clearDeviceMetricsOverride");
  await browser.send("Page.navigate", { url: base + "/accounts.html" });
  await wait("protected Accounts link", "location.search === '?next=accounts' && document.querySelector('#login-form')?.hidden === false");
  await click("#remember-device");
  assert.equal(await evaluate("Boolean(document.querySelector('#accounts, #message-input, #app-root'))"), false);
  await evaluate("document.querySelector('#login-password').value='browser-smoke-only-password'; document.querySelector('#login-form').requestSubmit(); true");
  await wait("owner returned to Accounts", "location.pathname === '/accounts.html' && document.querySelector('#owner')?.hidden === false");
  assert.match(await evaluate("document.getElementById('owner-session').textContent"), /Remembered in this browser/);
  await click("nav a");
  await wait("owner home", "document.querySelector('#accounts-btn')?.hidden === false");
  console.log("Signed-out mobile screens, private Accounts link and owner return path passed.");
  await click("#accounts-btn");
  await wait("owner account", "document.querySelector('#owner')?.hidden === false");
  assert.equal(await evaluate("document.querySelector('#setup').open"), false);
  await click("#setup summary");
  await wait("Google setup", "document.querySelector('#setup')?.open");
  assert.equal(await evaluate("document.getElementById('auto-approve').getAttribute('aria-checked')"), "true");
  await click("#auto-approve");
  await wait("manual approval", "document.getElementById('auto-approve').textContent === 'Off' && !document.getElementById('auto-approve').disabled");
  await click("#auto-approve");
  await wait("automatic approval", "document.getElementById('auto-approve').textContent === 'On' && !document.getElementById('auto-approve').disabled");
  assert.equal(await evaluate("document.querySelector('#origin').textContent"), base);
  await evaluate("document.querySelector('#client-id').value='123456789-fixture.apps.googleusercontent.com'; document.querySelector('#password').value='browser-smoke-only-password'; document.querySelector('#configuration').requestSubmit(); true");
  await wait("client settings", "document.querySelector('#setup-state')?.textContent==='Configured' && !document.querySelector('#password').value");
  const owner = await fetch(base + "/api/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "browser-smoke-only-password" }),
  });
  const cookie = owner.headers.getSetCookie().map(x => x.split(";")[0]).join("; ");
  const admin = async body => {
    const response = await fetch(base + "/api/accounts/admin" + (body ? "/manage" : ""), {
      method: body ? "POST" : "GET", headers: { Cookie: cookie, "X-SIA-Accounts": "1", "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok);
    return response.json();
  };
  await click("#signout");
  await wait("Google on login page", "document.querySelector('#google-fixture') && !document.querySelector('#google-panel').hidden");
  assert.equal(await evaluate("document.querySelector('#google-button').getBoundingClientRect().top < document.querySelector('#username').getBoundingClientRect().top"), true);
  await click("#owner-mode");
  assert.equal(await evaluate("document.querySelector('#google-panel').hidden"), true);
  await click("#owner-mode");
  await click("#signup-mode");
  await evaluate("document.querySelector('#username').value='ChromeUser'; document.querySelector('#member-password').value='synthetic-member-only';document.querySelector('#repeat-password').value='different-password';document.querySelector('#member-form').requestSubmit();true");
  await wait("mismatch warning", "document.querySelector('#notice')?.textContent.includes('do not match')");
  await evaluate("document.querySelector('#repeat-password').value='synthetic-member-only';document.querySelector('#member-form').requestSubmit();true");
  await wait("SIA sign-up", "document.querySelector('#workspace')?.hidden === false && document.querySelector('#email').textContent.includes('@chromeuser')");
  assert.match(await evaluate("document.getElementById('member-session').textContent"), /browser session only/);
  assert.equal((await admin()).accounts[0].username, "chromeuser");
  await click("#signout");
  await wait("new sign-in", "document.querySelector('#member-form')?.onsubmit");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await click("#remember-device");
  await evaluate("document.querySelector('#username').value='chromeuser'; document.querySelector('#member-password').value='synthetic-member-only';document.querySelector('#member-form').requestSubmit();true");
  await wait("SIA sign-in", "document.querySelector('#workspace')?.hidden === false && document.querySelector('#close-account')?.hidden === false");
  const initialSession = await evaluate("(async()=> (await api('current')).sessionId)()");
  await evaluate("window.beforeRememberReload = true; true");
  await browser.send("Page.reload", { ignoreCache: true });
  await wait("remembered member after reload", "!window.beforeRememberReload && document.querySelector('#workspace')?.hidden === false && document.querySelector('#member-session.remembered')");
  assert.equal(await evaluate("(async()=> (await api('current')).sessionId)()"), initialSession);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "remembered member fits phone");
  await click("#member-support > summary");
  await wait("support preview", "!document.querySelector('#support-review').hidden");
  assert.equal((await admin()).support.open.length, 0, "preview must not open a request");
  await click("#approve-support");
  await wait("member support", "!document.querySelector('#support-live').hidden");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "support fits phone");
  const [ticket] = (await admin()).support.open;
  assert.equal(ticket.topic, "connection");
  await evaluate("window.beforeSupportReload=true; true");
  await browser.send("Page.reload", { ignoreCache: true });
  await wait("support restored without new approval", "!window.beforeSupportReload && document.querySelector('#support-live')?.hidden===false");
  assert.equal((await admin()).support.open[0].id, ticket.id);
  const ack = await fetch(base + "/api/accounts/admin/support", {
    method: "POST", headers: { Cookie: cookie, "X-SIA-Accounts": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: ticket.accountId, id: ticket.id, action: "acknowledge" }),
  });
  assert.ok(ack.ok);
  await wait("support update", "document.querySelector('#support-note').textContent.includes('acknowledged')");
  await click("#end-support");
  await wait("support cancelled", "document.querySelector('#support-history').textContent.includes('Ended by member')");
  assert.equal((await admin()).support.open.length, 0);
  console.log("Mobile support preview, approval, refresh, acknowledgement and cancellation passed.");
  await browser.send("Emulation.clearDeviceMetricsOverride");
  console.log("Owner and SIA sign-in choice, opt-in reset and phone-width refresh without a second sign-in passed.");
  assert.equal((await admin()).accounts[0].loginCount, 2);
  await click("#close-account summary");
  await evaluate("window.confirm=()=>true;document.querySelector('#close-password').value='synthetic-member-only';document.querySelector('#close-form').requestSubmit();true");
  await wait("account closed", "document.querySelector('#google-panel')?.hidden === false");
  assert.equal((await admin()).accounts.length, 0);
  console.log("SIA sign-up, password confirmation, repeat sign-in, directory session counts and closing an empty account passed.");
  await wait("Google prompt", "document.getElementById('google-fixture')");
  assert.equal(await evaluate("document.querySelector('#remember-device').checked"), false);
  await click("#remember-device");
  assert.deepEqual(await evaluate("window.buttonSettings"), { ux: "popup", automatic: false, buttonAutomatic: false, text: "continue_with", hint: false });
  assert.equal(await evaluate("location.pathname"), "/");
  await click("#google-fixture");
  await wait("account choice", "document.getElementById('choose-demo')");
  assert.equal(await evaluate("location.pathname"), "/");
  assert.equal((await admin()).accounts.length, 0);
  await click("#choose-demo");
  await wait("automatic member access", "document.querySelector('#workspace') && !document.querySelector('#workspace').hidden && !document.querySelector('#member').hidden");
  const waitForOnline = async expected => {
    for (let i = 0; i < 60; i++) {
      const [entry] = (await admin()).accounts;
      if (entry?.sessions[0]?.online === expected) return entry;
      await delay(120);
    }
    throw new Error("Member presence did not change to " + expected);
  };
  const account = await waitForOnline(true);
  assert.match(await evaluate("document.getElementById('member-session').textContent"), /Remembered in this browser/);
  assert.match(account.sessions[0].device, /Chrome|Edge/);
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", background: false });
  try {
    await wait("member tab hidden", "document.hidden");
    await waitForOnline(false);
  } finally {
    await browser.send("Target.closeTarget", { targetId });
  }
  await wait("member tab visible", "!document.hidden");
  await waitForOnline(true);
  console.log("Switching away from the member tab cleared online status. Returning restored it.");
  assert.equal(account.access, "approved");
  assert.equal(account.provider, "google");
  assert.equal(account.loginCount, 1);
  console.log("Google sign-in appeared on the first screen. A simulated account choice went directly to member chat.");
  assert.equal(await evaluate("document.querySelector('#waiting').hidden"), true);
  await evaluate("document.getElementById('message').value='A test question'; document.getElementById('send-form').requestSubmit(); true");
  await wait("member reply", "document.querySelector('.turn.assistant')?.textContent.includes('Fixture reply')");
  await click("#new-chat");
  assert.equal(await evaluate("document.querySelectorAll('.turn').length"), 0);
  await evaluate("const pick = document.getElementById('chats'); pick.selectedIndex=1; pick.dispatchEvent(new Event('change')); true");
  assert.equal(await evaluate("document.querySelectorAll('.turn').length"), 2);
  const selectChat = id => evaluate("document.getElementById('chats').value=" + JSON.stringify(id) + ";document.getElementById('chats').dispatchEvent(new Event('change'));true");
  const sendText = text => evaluate("document.getElementById('message').value=" + JSON.stringify(text) + ";document.getElementById('send-form').requestSubmit();true");
  const typeDraft = text => evaluate("document.getElementById('message').value=" + JSON.stringify(text) + ";document.getElementById('message').dispatchEvent(new Event('input'));true");
  const firstChat = await evaluate("document.getElementById('chats').value");
  await typeDraft("Unsent in the first chat");
  await click("#new-chat");
  await typeDraft("A separate unsent draft");
  await selectChat(firstChat);
  const firstDraft = await evaluate("document.getElementById('message').value");
  await click("#new-chat");
  const blankDraft = await evaluate("document.getElementById('message').value");
  await sendText("Another test question");
  await wait("second chat reply", "document.querySelector('.turn.assistant')?.textContent.includes('Another test question')");
  const secondChat = await evaluate("document.getElementById('chats').value");
  await selectChat(firstChat);
  await evaluate("window.priorAccountPage = true; true");
  await browser.send("Page.reload", { ignoreCache: true });
  await wait("saved member chat after refresh", "!window.priorAccountPage && document.querySelectorAll('.turn').length===2");
  const restored = await evaluate("document.getElementById('chats').value");
  assert.deepEqual({ firstDraft, blankDraft, openedSameChat: restored === firstChat },
    { firstDraft: "Unsent in the first chat", blankDraft: "A separate unsent draft", openedSameChat: true });
  assert.notEqual(firstChat, secondChat);
  assert.equal(await evaluate("document.getElementById('message').value"), "");
  await evaluate(`(() => {
    const original = window.fetch;
    window.submissions = 0;
    window.fetch = async (url, opts) => {
      if (url !== "/api/accounts/chat") return original(url, opts);
      window.submissions++;
      const response = await original(url, opts);
      await response.text();
      throw new Error("Simulated lost member reply");
    };
  })()`);
  await sendText("Recover a dropped response");
  await wait("recovery without replay", "document.querySelectorAll('.turn').length === 4 && !document.querySelector('#send').disabled");
  assert.equal(await evaluate("window.submissions"), 1);
  assert.match(await evaluate("document.querySelector('.turn:last-child').textContent"), /Fixture reply to Recover a dropped response/);
  await click("#new-chat");
  await sendText("Slow member reply");
  const running = await evaluate(`(async () => {
    const pointer = JSON.parse(sessionStorage.getItem("sia-member-view"));
    if (!pointer?.requestId) return false;
    for (let i = 0; i < 20; i++) {
      const data = await api("history", { requestId: pointer.requestId });
      if (data.requestStatus === "running") return true;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return false;
  })()`);
  assert.equal(running, true, "the original request must be running before reload");
  await browser.send("Page.reload", { ignoreCache: true });
  await wait("reply saved across refresh", "document.querySelector('.turn.assistant')?.textContent.includes('Slow member reply') && !document.querySelector('#workspace').hidden");
  const turns = await evaluate("document.querySelectorAll('.turn').length");
  assert.equal(turns, 2);
  await evaluate("window.confirm=()=>true; true");
  await click("#delete");
  await wait("member deletion", "document.querySelectorAll('.turn').length === 0 && document.getElementById('chats').options.length === 3");
  console.log("Verified automatic approval, separate drafts, selected chat restore, reply recovery and deletion.");
  await click("#signout");
  await wait("owner login", "document.querySelector('#login-form')?.onsubmit");
  await waitForOnline(false);
  await click("#owner-mode");
  await evaluate("document.querySelector('#login-password').value='browser-smoke-only-password'; document.querySelector('#login-form').requestSubmit(); true");
  await wait("owner controls again", "document.querySelector('#accounts-btn')?.hidden === false");
  await click("#accounts-btn");
  await wait("account list", "document.querySelector('#accounts')?.textContent.includes('demo@example.test')");
  assert.equal(await evaluate("document.getElementById('active').textContent"), "0");
  assert.equal(await evaluate("document.getElementById('online').textContent"), "0");
  const filterProvider = provider => evaluate("document.getElementById('provider-filter').value=" + JSON.stringify(provider)
    + ";document.getElementById('provider-filter').dispatchEvent(new Event('change'));true");
  await filterProvider("sia");
  assert.equal(await evaluate("document.querySelectorAll('#accounts article').length"), 0);
  await filterProvider("google");
  assert.equal(await evaluate("document.querySelectorAll('#accounts article').length"), 1);
  await evaluate("document.getElementById('search').value='unknown'; document.getElementById('search').dispatchEvent(new Event('input')); true");
  assert.equal(await evaluate("document.querySelectorAll('#accounts article').length"), 0);
  await evaluate("document.getElementById('search').value='demo'; document.getElementById('search').dispatchEvent(new Event('input')); true");
  await click("#accounts summary");
  const profile = await evaluate("document.querySelector('#accounts .member-profile').innerText");
  assert.match(profile, /Member demo/);
  assert.match(profile, /demo@example.test/);
  assert.match(profile, /verified at sign-in/);
  assert.match(profile, /First SIA sign-in/);
  assert.doesNotMatch(profile, /Unavailable|undefined|Invalid Date|test-identity|synthetic-member-only/);
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "expanded Google details fit a phone");
  await browser.send("Emulation.clearDeviceMetricsOverride");
  console.log("Owner provider filtering, Google profile and sign-in dates passed on desktop and at phone width.");
  assert.match(await evaluate("document.querySelector('#accounts .session').innerText"), /signed out/);
  assert.match(await evaluate("document.querySelector('#accounts .session .device-label').innerText"), /Chrome|Edge/);
  // A second simulated device signs into the same fixture while the owner
  // watches. No real Google session or remote browser is involved.
  const jar = new Map();
  const visit = async (path, body, sessionId) => {
    const response = await fetch(base + "/api/accounts/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json", "X-SIA-Accounts": "1",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1) Version/17.0 Mobile/15E148 Safari/604.1",
        Cookie: [...jar.values()].join("; "),
        ...(sessionId ? { "X-SIA-Member-Session": sessionId } : {}),
      },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, path + " returned " + response.status);
    for (const value of response.headers.getSetCookie()) jar.set(value.split("=")[0], value.split(";")[0]);
    return response.json();
  };
  const { nonce } = await visit("challenge", {});
  await visit("google", { nonce, credential: "test-identity|" + nonce + "|demo" });
  const { sessionId } = await visit("current");
  await visit("presence", { tab: require("node:crypto").randomUUID(), sequence: 1, visible: true }, sessionId);
  await visit("support/start", { topic: "history", latencyMs: 125, approved: true, previousId: null }, sessionId);
  await wait("automatic support queue update", "document.querySelector('#support-queue').textContent.includes('125 ms')", 35000);
  await click("#support-queue .primary");
  await wait("owner acknowledged", "document.querySelector('#support-queue').textContent.includes('Owner acknowledged')");
  await click("#support-queue .danger");
  await wait("owner closed", "document.querySelector('#support-recent').textContent.includes('Closed by owner')");
  assert.equal((await visit("support", null, sessionId)).history[0].status, "closed");
  console.log("Owner support queue, acknowledgement, closure and member history passed.");
  await wait("automatic online refresh", "document.querySelector('#online').textContent==='1' && document.querySelector('#accounts .badge.online')", 30000);
  assert.match(await evaluate("document.querySelector('#accounts .identity .device-label').textContent"), /Safari on iPhone/);
  assert.equal(await evaluate("document.querySelector('#accounts details').open"), true);
  const filterAccess = value => evaluate("document.getElementById('filter').value=" + JSON.stringify(value)
    + ";document.getElementById('filter').dispatchEvent(new Event('change'));true");
  await filterAccess("online");
  assert.equal(await evaluate("document.querySelectorAll('#accounts article').length"), 1);
  await visit("logout", {}, sessionId);
  await click("#refresh");
  await wait("online filter after sign-out", "document.querySelector('#online').textContent==='0' && !document.querySelector('#accounts article')");
  await filterAccess("all");
  console.log("Owner auto-refresh, open profile, device label, online filter and sign-out passed.");
  await evaluate("window.confirm=()=>true; true");
  await click("#accounts .danger");
  await wait("blocked account", "document.querySelector('#accounts .badge')?.textContent==='blocked'");
  await evaluate("window.testOtherTab = window.open('/accounts.html', 'isolated-accounts-check'); true");
  await wait("second owner tab", "window.testOtherTab?.document?.querySelector('#accounts .badge')?.textContent==='blocked'");
  await evaluate("window.testOtherTab.document.getElementById('signout').click(); true");
  await wait("owner logout in both tabs", "document.querySelector('#member-form')?.onsubmit && !document.querySelector('#accounts') && !document.querySelector('#message-input')");
  console.log("Signing out in a separate tab removed the owner directory from the first tab.");
  console.log("Isolated Accounts UI passed with a simulated Google identity, owner setup, approval, private chats, sign-out, search, history and blocking.");
};
