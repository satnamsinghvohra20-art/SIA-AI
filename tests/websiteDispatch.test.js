const test = require("node:test");
const assert = require("node:assert/strict");
const { tryFastDispatch } = require("../server/fastDispatcher");
const browser = require("../server/deviceControl/browserBridge");
const desktop = require("../server/deviceControl/desktopBridge");

function hostedRuntime(t) {
  const old = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test";
  t.after(() => {
    if (old === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = old;
  });
  t.mock.method(browser, "isConnected", id => id === "site-test");
}

function hosted(t) {
  hostedRuntime(t);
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

test("a browser-only session scrolls without waiting for a PC, but PC actions still need one", async t => {
  hostedRuntime(t);
  t.mock.method(desktop, "isConnected", () => false);
  const wait = t.mock.method(desktop, "waitForReconnect", async () => false);
  const scroll = t.mock.method(browser, "sendCommand", async (id, type, data) => {
    assert.equal(id, ctx.sessionId);
    assert.equal(type, "SIA_DEVICE_ACTION");
    assert.equal(data.action, "ui_scroll");
    assert.deepEqual(data.params, { direction: "down", amount: 2 });
    return { scrolled: data.params };
  });
  const task = await tryFastDispatch("scroll down 2", ctx);
  assert.equal(task.ok, true, task.answer);
  assert.equal(wait.mock.callCount(), 0);
  assert.equal(scroll.mock.callCount(), 1);
  const offline = await tryFastDispatch("scroll up", { sessionId: "other" });
  assert.equal(offline.ok, false);
  assert.match(offline.answer, /browser companion is not connected/i);
  const pc = await tryFastDispatch("take screenshot", ctx);
  assert.equal(pc.ok, false);
  assert.equal(wait.mock.callCount(), 1);
  assert.equal(scroll.mock.callCount(), 1);
});

test("browser navigation keys retain DOM casing and never imply a form submission", async t => {
  hostedRuntime(t);
  t.mock.method(desktop, "isConnected", () => false);
  const wait = t.mock.method(desktop, "waitForReconnect", async () => false);
  const sent = [];
  t.mock.method(browser, "sendCommand", async (id, type, data) => {
    assert.equal(data.action, "ui_press_key");
    sent.push(data.params.key);
    return { pressed: data.params.key, synthetic: true };
  });
  for (const key of ["Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    const result = await tryFastDispatch("press " + key.toLowerCase(), ctx);
    assert.equal(result.ok, true, result.answer);
    assert.equal(sent.at(-1), key);
    assert.match(result.answer, /page|browser/i);
  }
  for (const key of ["enter", "return"]) {
    assert.equal((await tryFastDispatch("press " + key, ctx)).deferredForApproval, true);
  }
  assert.equal(sent.length, 6);
  assert.equal(wait.mock.callCount(), 0);
});

test("browser page reads require complete matching fields and stop subsequent steps on failure", async t => {
  const { GoalPlanner } = require("../server/goalPlanner");
  t.mock.method(browser, "isConnected", () => true);
  let response = { title: "Visible title", visibleElements: ["not requested"] };
  let sent;
  t.mock.method(browser, "sendCommand", async (id, type, data) => {
    assert.equal(type, "SIA_DEVICE_ACTION");
    assert.equal(data.action, "ui_read_screen");
    sent = data.params;
    return response;
  });
  const title = await tryFastDispatch("Read the title of the current browser page", ctx);
  assert.deepEqual(sent, { titleOnly: true });
  assert.equal(title.answer, "Visible title");
  assert.doesNotMatch(JSON.stringify(title), /not requested/);
  const read = "Read the Credits and Reading Level fields from the visible table on the current browser page";
  assert.equal((await tryFastDispatch(read, ctx)).ok, false);
  assert.deepEqual(sent, { tableFields: ["Credits", "Reading Level"] });
  response = { fields: [{ name: "Credits", value: "Editor" }] };
  const planner = new GoalPlanner();
  const plan = await planner.executeDAG(planner.decompose(read + " then open Wikipedia"), ctx);
  assert.equal(plan.completed, false);
  assert.equal(plan.steps[1].status, "pending");
  response.fields.push({ name: "Reading Level", value: "42" });
  const success = await tryFastDispatch(read, ctx);
  assert.equal(success.answer, "Credits: Editor\nReading Level: 42");
  response.fields.reverse();
  assert.equal((await tryFastDispatch(read, ctx)).ok, false);
  await tryFastDispatch("Read the title, author and language in the About this eBook table on the current browser page. Return all three values.", ctx);
  assert.deepEqual(sent, { tableFields: ["title", "author", "language"], tableName: "About this eBook" });
});

test("a successful browser read with a missing-data response is not a completed extraction", async () => {
  const { stepLoop } = require("../server/deviceControl/agentLoop");
  const store = require("../server/deviceControl/taskStore");
  const task = store.createTask("missing-table", "Read the missing rows of this browser page");
  let read = false;
  const result = await stepLoop(task, {
    invokeModel: async () => read
      ? { content: "The fields are not present in the visible table." }
      : { tool_calls: [{ id: "screen", type: "function", function: { name: "ui_read_screen", arguments: "{}" } }] },
    executeActionImpl: async () => { read = true; return { ok: true, result: { visibleElements: [] } }; },
  });
  assert.equal(read, true);
  assert.equal(result.status, "error");
});

test("web searches preserve the query and use the intended site, never Start apps", async t => {
  const seen = hosted(t);
  for (const [task, url] of [
    ["Find fastapi on PyPI", "https://pypi.org/project/fastapi/"],
    ["Find web frameworks on PyPI", "https://pypi.org/search/?q=web%20frameworks"],
    ["Find Flask on pypi.org", "https://pypi.org/project/Flask/"],
    ["Translate bonjour from French to English on Google Translate", "https://translate.google.com/?sl=fr&tl=en&text=bonjour&op=translate"],
    ["Translate open the door and close the window on Google Translate", "https://translate.google.com/?sl=auto&tl=en&text=open%20the%20door%20and%20close%20the%20window&op=translate"],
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

test("spoken then-search stays on the named site with one navigation and no PC", async t => {
  const seen = hosted(t);
  t.mock.method(desktop, "isConnected", () => false);
  const { isSafeDeterministicFastIntent } = require("../server/fastDispatcher");
  const { splitCompoundClauses } = require("../server/taskClauses");
  for (const [task, url] of [
    ["Open YouTube then search for classical music", "https://www.youtube.com/results?search_query=classical%20music"],
    ["Open YouTube and then search for live piano", "https://www.youtube.com/results?search_query=live%20piano"],
    ["Open Google Maps, then search for restaurants", "https://www.google.com/maps/search/restaurants"],
    ["Sia, please open Wikipedia then find Apollo 11", "https://en.wikipedia.org/wiki/Special:Search?search=Apollo%2011"],
  ]) {
    assert.deepEqual(splitCompoundClauses(task), [task]);
    assert.equal(isSafeDeterministicFastIntent(task), true, task);
    const result = await tryFastDispatch(task, ctx);
    assert.equal(result.ok, true, result.answer);
    assert.deepEqual(seen.splice(0), [url]);
  }
  for (const task of ["Open Wikipedia then scroll down", "Open YouTube then search for reviews on Wikipedia",
    "Open Calculator then search for recipes", "Open Wikipedia then search Google for reviews"]) {
    assert.equal(splitCompoundClauses(task).length, 2, task);
  }
  const withPayload = "Open YouTube then search for piano then close the window";
  assert.deepEqual(splitCompoundClauses(withPayload), [withPayload]);
  const ambiguous = await tryFastDispatch(withPayload, ctx);
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.answer, /No search was sent/);
  assert.deepEqual(seen, []);
  assert.equal((await tryFastDispatch('Open YouTube then search for "piano then close the window"', ctx)).ok, true);
  assert.deepEqual(seen.splice(0), ["https://www.youtube.com/results?search_query=%22piano%20then%20close%20the%20window%22"]);
  assert.equal(isSafeDeterministicFastIntent("Open WhatsApp and search for names"), false);
  assert.equal(isSafeDeterministicFastIntent("Open Amazon then search for phones and add to cart"), false);
  assert.equal((await tryFastDispatch("Open Amazon then search for phones and add to cart", ctx)).deferredForApproval, true);
  assert.deepEqual(seen, []);
});

test("a mixed PC, calculation and search plan sends only the terms and reads the exact result tab", async t => {
  hostedRuntime(t);
  const { GoalPlanner } = require("../server/goalPlanner");
  const { splitCompoundClauses } = require("../server/taskClauses");
  const planner = new GoalPlanner();
  const calls = [];
  t.mock.method(desktop, "isConnected", () => true);
  t.mock.method(desktop, "sendCommand", async (sid, action) => {
    calls.push(action);
    return { platform: "win32", cpuCount: 8, totalMemoryMB: 16000 };
  });
  t.mock.method(browser, "sendCommand", async (sid, type, p) => {
    if (type === "SIA_OPEN_URL") {
      calls.push(p.url);
      return { opened: true, navigationId: "this-result" };
    }
    calls.push([p.action, p.navigationId, p.params]);
    return { title: "how rainbows form - YouTube" };
  });
  const title = "read the title of the current browser page";
  const search = "open YouTube then search for how rainbows form";
  const task = "Show system information then calculate 82 minus 19 then " + search + " then " + title;
  assert.deepEqual(splitCompoundClauses(task), ["Show system information", "calculate 82 minus 19", search, title]);
  const report = await planner.executeDAG(planner.decompose(task), ctx);
  assert.equal(report.completed, true, report.summary);
  assert.match(report.summary, /2\. 63[\s\S]+4\. how rainbows form - YouTube/);
  assert.doesNotMatch(JSON.stringify(report), /this-result/);
  const expected = ["https://www.youtube.com/results?search_query=how%20rainbows%20form",
    ["ui_read_screen", "this-result", { titleOnly: true }]];
  assert.deepEqual(calls.splice(0), ["get_system_info", ...expected]);
  for (const instruction of [
    "Search YouTube for how rainbows form then read the page title",
    "Open YouTube and search for how rainbows form, then tell me the tab title",
    "Find how rainbows form on YouTube and then show the current page title",
  ]) {
    const result = await tryFastDispatch(instruction, ctx);
    assert.equal(result.ok, true, result.answer);
    assert.deepEqual(calls.splice(0), expected, instruction);
  }
  const crossSite = "Open Wikipedia then search for how rainbows form on YouTube then read the page title";
  assert.deepEqual(splitCompoundClauses(crossSite), ["Open Wikipedia", "search for how rainbows form on YouTube", "read the page title"]);
  const result = await tryFastDispatch(crossSite, ctx);
  assert.equal(result.ok, true, result.answer);
  assert.match(calls.shift(), /^https:\/\/(?:[a-z]+\.)?wikipedia\.org\/?$/);
  assert.deepEqual(calls, expected);
});

test("ambiguous follow-ups stay out of site searches and quoted words stay in", async t => {
  const seen = hosted(t);
  for (const instruction of [
    "Search YouTube for clouds then close the window",
    "Search YouTube for cart then check my files",
    "Find clouds then show system information",
    "Look up clouds then check my files",
    "Open YouTube and search for clouds then read the page title then lock my PC",
  ]) {
    const result = await tryFastDispatch(instruction, ctx);
    assert.equal(result.ok, false, instruction);
    assert.match(result.answer, /No search was sent/);
    assert.deepEqual(seen, []);
  }
  const result = await tryFastDispatch('Search YouTube for "clouds then read the page title"', ctx);
  assert.equal(result.ok, true, result.answer);
  assert.deepEqual(seen, ["https://www.youtube.com/results?search_query=%22clouds%20then%20read%20the%20page%20title%22"]);
});

test("a search without a tab reference cannot read an unrelated page in the next step", async t => {
  hostedRuntime(t);
  const calls = [];
  t.mock.method(browser, "sendCommand", async (sid, type) => {
    calls.push(type);
    return type === "SIA_OPEN_URL" ? {opened:true} : {title:"Wrong tab"};
  });
  const result = await tryFastDispatch("Search YouTube for clouds then read the page title", ctx);
  assert.equal(result.ok, false);
  assert.match(result.answer, /could not verify.*tab/i);
  assert.deepEqual(calls, ["SIA_OPEN_URL"]);
});

test("an older companion must identify the opened tab before a follow-up scroll or key press", async t => {
  hostedRuntime(t);
  const calls = [];
  t.mock.method(browser, "sendCommand", async (_, type, params) => {
    calls.push(params.action || type);
    return type === "SIA_OPEN_URL" ? { opened: true, reusedTab: true } : { ok: true };
  });
  for (const instruction of ["Scroll down", "Press PageDown"]) {
    const plan = { ...ctx, browserPlan: {} };
    assert.equal((await tryFastDispatch("Open Wikipedia", plan)).ok, true);
    const result = await tryFastDispatch(instruction, plan);
    assert.deepEqual(calls.splice(0), ["SIA_OPEN_URL"], instruction);
    assert.equal(result.ok, false, instruction);
    assert.match(result.answer, /could not verify.*tab.*reload.*SIA Companion/i);
    assert.equal((await tryFastDispatch(instruction, ctx)).ok, true);
    assert.deepEqual(calls.splice(0), [instruction === "Scroll down" ? "ui_scroll" : "ui_press_key"]);
  }
});

test("site plans carry only their own navigation through scroll and read, including named websites", async t => {
  hostedRuntime(t);
  const { GoalPlanner } = require("../server/goalPlanner");
  const planner = new GoalPlanner();
  const calls = [];
  let page = 0;
  t.mock.method(browser, "sendCommand", async (id, type, request) => {
    if (type === "SIA_OPEN_URL") return { opened: true, navigationId: "nav-" + ++page };
    calls.push([request.action, request.navigationId]);
    return request.action === "ui_scroll" ? {scrolled: true} : {title: "example title"};
  });
  const read = "read the title of the current browser page";
  const task = "Open Wikipedia then scroll down then " + read + " then open https://example.org/ then " + read;
  const report = await planner.executeDAG(planner.decompose(task), ctx);
  assert.equal(report.completed, true, report.summary);
  assert.doesNotMatch(JSON.stringify(report), /nav-\d/);
  assert.equal((await tryFastDispatch(read, ctx)).ok, true);
  assert.equal((await tryFastDispatch("Open Wikipedia then " + read, ctx)).ok, true);
  assert.deepEqual(calls, [
    ["ui_scroll", "nav-1"], ["ui_read_screen", "nav-1"], ["ui_read_screen", "nav-2"],
    ["ui_read_screen", undefined], ["ui_read_screen", "nav-3"],
  ]);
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
