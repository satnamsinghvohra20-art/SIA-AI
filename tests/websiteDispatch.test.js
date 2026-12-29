const test = require("node:test");
const assert = require("node:assert/strict");
const { tryFastDispatch } = require("../server/fastDispatcher");
const browser = require("../server/deviceControl/browserBridge");
const desktop = require("../server/deviceControl/desktopBridge");

function hosted(t) {
  const old = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test";
  t.after(() => {
    if (old === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = old;
  });
  t.mock.method(browser, "isConnected", id => id === "site-test");
  t.mock.method(desktop, "isConnected", () => true);
  const pc = t.mock.method(desktop, "sendCommand", () => { throw new Error("Unexpected PC command"); });
  t.after(() => assert.equal(pc.mock.callCount(), 0));
  const seen = [];
  t.mock.method(browser, "sendCommand", async (sid, type, params) => {
    assert.equal(sid, "site-test");
    assert.equal(type, "SIA_OPEN_URL");
    seen.push(params.url);
    return { opened: true };
  });
  return seen;
}
const ctx = { sessionId: "site-test", ownerId: "owner" };

test("web searches preserve the query and use the intended site, never Start apps", async t => {
  const seen = hosted(t);
  for (const [task, url] of [
    ["Find fastapi on PyPI", "https://pypi.org/project/fastapi/"],
    ["Find web frameworks on PyPI", "https://pypi.org/search/?q=web%20frameworks"],
    ["Find Flask on pypi.org", "https://pypi.org/project/Flask/"],
    ["Translate bonjour from French to English on Google Translate", "https://translate.google.com/?sl=fr&tl=en&text=bonjour&op=translate"],
    ["Open Google Translate with query Hello from English to Punjabi", "https://translate.google.com/?sl=en&tl=pa&text=Hello&op=translate"],
    ["Search for buenos dias on Google Translate", "https://translate.google.com/?sl=auto&tl=en&text=buenos%20dias&op=translate"],
    ["Search for Goa in winter on Google Maps", "https://www.google.com/maps/search/Goa%20in%20winter"],
    ["Open MDN and search for Array.map", "https://developer.mozilla.org/en-US/search?q=Array.map"],
    ["Look up tea & coffee on DuckDuckGo", "https://duckduckgo.com/?q=tea%20%26%20coffee"],
    ["Search Open Library for Dune", "https://openlibrary.org/search?q=Dune"],
    ["Search npm for lodash", "https://www.npmjs.com/search?q=lodash"],
    ["Search MDN for key in object", "https://developer.mozilla.org/en-US/search?q=key%20in%20object"],
    ["Find Chandrayaan-3 on Wikipedia", "https://en.wikipedia.org/wiki/Special:Search?search=Chandrayaan-3"],
    ["Search for parks on OpenStreetMap", "https://www.openstreetmap.org/search?query=parks"],
    ["Open Google Maps", "https://maps.google.com/"],
    ["Open Google News", "https://news.google.com/"],
    ["Visit https://example.org/Case/Sensitive?a=One%20Two&b=2#Part", "https://example.org/Case/Sensitive?a=One%20Two&b=2#Part"],
    ["Open example.org/MixedCase", "https://example.org/MixedCase"],
  ]) {
    const result = await tryFastDispatch(task, ctx);
    assert.equal(result.ok, true, task + ": " + result.answer);
    assert.deepEqual(seen.splice(0), [url], task);
  }
});

test("unknown services, protected actions and browser failures cannot produce a false success", async t => {
  const seen = hosted(t);
  for (const task of ["Find report in private notes", "Search for item on notgoogle.example", "Find test on WhatsApp",
    "Translate hello from English to Unknown on Google Translate",
    "Open notgoogle.example with query private", "Open https://user:password@example.org/"]) {
    const result = await tryFastDispatch(task, ctx);
    assert.equal(result.ok, false, task);
    assert.deepEqual(seen, []);
  }
  assert.equal((await tryFastDispatch("Find the cheapest monitor on Amazon and add it to my cart", ctx)).deferredForApproval, true);
  assert.equal((await tryFastDispatch("Translate bonjour from French to English", ctx)).matched, false);
  const failure = await tryFastDispatch("Find FastAPI on PyPI", { sessionId: "offline" });
  assert.equal(failure.ok, false);
  assert.match(failure.answer, /browser companion is not connected/i);
  assert.deepEqual(seen, []);
});
