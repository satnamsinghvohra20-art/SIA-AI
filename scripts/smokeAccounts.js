const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

// This check runs only against the isolated loopback test server. Both Google
// and model responses are local fixtures. No real Google session is used.
module.exports = async function checkAccounts(browser, base) {
  if (new URL(base).hostname !== "127.0.0.1") throw new Error("Expected isolated account test server");
  const evaluate = expression => browser.evaluate(expression);
  const wait = async (description, expression) => {
    const deadline = Date.now() + 15000;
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
    "window.google = {accounts:{id:{initialize(settings){init=settings},renderButton(parent){",
    "const button = document.createElement('button');button.id = 'google-fixture';",
    "button.textContent='Simulate Google';button.onclick=()=>init.callback({credential:'test-identity|'+init.nonce+'|demo'});",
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
  await click("#accounts-btn");
  await wait("Google setup", "document.querySelector('#setup')?.open");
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
  await wait("Google sign-in link", "document.querySelector('#google-login-link') && !document.querySelector('#google-login-link').hidden");
  await click("#google-login-link");
  await wait("Google prompt", "document.getElementById('google-fixture')");
  await click("#google-fixture");
  await wait("member approval", "document.querySelector('#waiting') && !document.querySelector('#waiting').hidden && !document.querySelector('#member').hidden");
  const [account] = (await admin()).accounts;
  assert.equal(account.access, "pending");
  await admin({ action: "approve", accountId: account.id });
  await click("#recheck");
  await wait("member chat", "document.querySelector('#workspace') && !document.querySelector('#workspace').hidden");
  await evaluate("document.getElementById('message').value='A test question'; document.getElementById('send-form').requestSubmit(); true");
  await wait("member reply", "document.querySelector('.turn.assistant')?.textContent.includes('Fixture reply')");
  await click("#new-chat");
  assert.equal(await evaluate("document.querySelectorAll('.turn').length"), 0);
  await evaluate("const pick = document.getElementById('chats'); pick.selectedIndex=1; pick.dispatchEvent(new Event('change')); true");
  assert.equal(await evaluate("document.querySelectorAll('.turn').length"), 2);
  await click("#signout");
  await wait("owner login", "document.querySelector('#login-overlay') && !document.querySelector('#login-overlay').hidden");
  await evaluate("document.querySelector('#login-password').value='browser-smoke-only-password'; document.querySelector('#login-form').requestSubmit(); true");
  await wait("owner controls again", "!document.querySelector('#accounts-btn').hidden");
  await click("#accounts-btn");
  await wait("account list", "document.querySelector('#accounts')?.textContent.includes('demo@example.test')");
  assert.equal(await evaluate("document.getElementById('active').textContent"), "0");
  await evaluate("document.getElementById('search').value='unknown'; document.getElementById('search').dispatchEvent(new Event('input')); true");
  assert.equal(await evaluate("document.querySelectorAll('#accounts article').length"), 0);
  await evaluate("document.getElementById('search').value='demo'; document.getElementById('search').dispatchEvent(new Event('input')); true");
  await click("#accounts summary");
  assert.match(await evaluate("document.querySelector('#accounts .session').innerText"), /signed out/);
  await evaluate("window.confirm=()=>true; true");
  await click("#accounts .danger");
  await wait("blocked account", "document.querySelector('#accounts .badge')?.textContent==='blocked'");
  await evaluate("window.testOtherTab = window.open('/accounts.html', 'isolated-accounts-check'); true");
  await wait("second owner tab", "window.testOtherTab?.document?.querySelector('#accounts .badge')?.textContent==='blocked'");
  await evaluate("window.testOtherTab.document.getElementById('signout').click(); true");
  await wait("owner logout in both tabs", "document.querySelector('#login-overlay') && !document.querySelector('#login-overlay').hidden && !document.querySelector('#accounts')");
  console.log("Signing out in a separate tab removed the owner directory from the first tab.");
  console.log("Isolated Accounts UI passed with a simulated Google identity, owner setup, approval, private chats, sign-out, search, history and blocking.");
};
