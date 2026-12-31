const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "browser-companion", "edge", "page-actions.js"), "utf8");
const firefoxScript = fs.readFileSync(path.join(__dirname, "..", "browser-companion", "firefox", "page-actions.js"), "utf8");

function createPage(buttonText = "Add to Cart", pageScript = script, { disabled = false, ariaDisabled = null } = {}) {
  let listener;
  let clickCount = 0;
  let doubleClickCount = 0;
  class Element {
    constructor(text) { this.innerText = text; this.textContent = text; this.disabled = disabled; }
    getAttribute(name) { return name === "aria-label" || name === "title" ? "" : name === "aria-disabled" ? ariaDisabled : null; }
    getBoundingClientRect() { return { left: 10, top: 10, width: 100, height: 30, right: 110, bottom: 40 }; }
    closest() { return this; }
    matches(selector) {
      if (selector === "a[href]") return false;
      if (selector === ":disabled") return this.disabled;
      return selector.includes("button") || selector.includes("input");
    }
    click() { clickCount += 1; }
    dispatchEvent(event) { if (event.type === "dblclick") doubleClickCount += 1; return true; }
  }
  const button = new Element(buttonText);
  const document = {
    title: "Product page",
    activeElement: null,
    body: {},
    querySelectorAll: (selector) => selector.includes("button") ? [button] : [],
    elementFromPoint: () => button,
  };
  const api = { runtime: { onMessage: { addListener(callback) { listener = callback; } } } };
  const context = {
    crypto: require("node:crypto").webcrypto,
    browser: api,
    chrome: api,
    document,
    location: { href: "https://shop.example/product" },
    innerWidth: 800,
    innerHeight: 600,
    Element,
    HTMLInputElement: class HTMLInputElement extends Element {},
    HTMLTextAreaElement: class HTMLTextAreaElement extends Element {},
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    window: {
      scrollY: 0,
      scrollBy({ top }) { this.scrollY = Math.min(450, Math.max(0, this.scrollY + top)); },
    },
    InputEvent: class InputEvent {},
    Event: class Event {},
    KeyboardEvent: class KeyboardEvent {},
    MouseEvent: class MouseEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    setTimeout,
    clearTimeout,
  };
  context.globalThis = context;
  vm.runInNewContext(pageScript, context);
  return {
    async send(action, params = {}, expectedUrl) {
      return new Promise((resolve) => {
        listener({ type: "SIA_PAGE_ACTION", action, params, expectedUrl }, {}, resolve);
      });
    },
    clickCount: () => clickCount,
    tables: data => {
      const makeCell = (text, flag) => Object.assign(new Element(text), {
        closest: () => null, querySelector: () => flag === "editable" ? {} : null,
        contains: () => flag !== "occluded",
      });
      const tables = data.map(rows => Object.assign(new Element("table"), {
        caption: new Element("Properties"),
        rows: rows.map(([name, value, flag]) => Object.assign(new Element(name), {
          cells: [makeCell(name), makeCell(value, flag)],
        })),
      }));
      document.querySelectorAll = selector => selector === "table" ? tables : [];
    },
    changeUrl: url => { context.location.href = url; },
    setResponse: (responseStatus, title) => {
      context.performance = { getEntriesByType: () => [{ responseStatus }] };
      document.title = title;
    },
    changePrice: text => {
      const query = document.querySelectorAll;
      document.querySelectorAll = selector => selector === "h1" ? [new Element("Nova headphones")]
        : selector.includes("itemprop") ? [new Element(text)] : query(selector);
    },
    doubleClickCount: () => doubleClickCount,
  };
}

for (const [browser, source] of [["Chromium", script], ["Firefox", firefoxScript]]) {
  test(browser + " stops linked actions on an HTTP error page and allows inspecting its title separately", async () => {
    const page = createPage("Inspect", source);
    const url = "https://shop.example/product";
    for (const [code, title] of [[403, "Forbidden"], [503, "Unavailable"], [0, "403 Forbidden"]]) {
      page.setResponse(code, title);
      const blocked = await page.send("ui_read_screen", { titleOnly: true }, url);
      assert.equal(blocked.ok, false);
      assert.match(blocked.error, /403|503/);
      assert.equal((await page.send("ui_scroll", { direction: "down" }, url)).ok, false);
      assert.equal((await page.send("ui_read_screen", { titleOnly: true })).title, title);
    }
    page.setResponse(200, "Client Challenge");
    const pending = await page.send("ui_scroll", { direction: "down" }, url);
    assert.equal(pending.ok, false);
    assert.match(pending.error, /website verification/i);
    assert.equal((await page.send("ui_read_screen", { titleOnly: true })).title, "Client Challenge");
    page.setResponse(200, "How to handle 403 Forbidden and Client Challenge");
    assert.equal((await page.send("ui_read_screen", { titleOnly: true }, url)).ok, true);
  });

  test(browser + " checks the final URL and reports movement only when the page actually scrolls", async () => {
    const page = createPage("Inspect", source);
    const scroll = { direction: "down", amount: 2 };
    const wrong = await page.send("ui_scroll", scroll, "https://shop.example/other");
    assert.equal(wrong.ok, false);
    assert.match(wrong.error, /page changed/i);
    const moved = await page.send("ui_scroll", scroll, "https://shop.example/product");
    assert.equal(moved.scrolled.pixels, 450);
    const edge = await page.send("ui_scroll", scroll);
    assert.equal(edge.ok, false);
    assert.match(edge.error, /did not move/);
    assert.equal((await page.send("ui_scroll", {direction: "up", amount: 1})).scrolled.pixels, 360);
  });

  test(browser + " reads only requested visible fields from a single matching table", async () => {
    const page = createPage("Inspect", source);
    const read = (tableName = "Properties") => page.send("ui_read_screen", { tableFields: ["Author", "Price"], tableName });
    const rows = [["Price:", "12"], ["Unused", "private"], ["Author", "A. Test"]];
    page.tables([rows]);
    assert.deepEqual(JSON.parse(JSON.stringify(await read())), { ok: true, fields: [
      { name: "Author", value: "A. Test" }, { name: "Price", value: "12" },
    ] });
    assert.equal((await read("Details")).ok, false);
    assert.deepEqual(JSON.parse(JSON.stringify(await page.send("ui_read_screen", { titleOnly: true }))), { ok: true, title: "Product page" });
    for (const tables of [[rows, rows], [rows.slice(0, 2), rows.slice(2)], [[...rows, rows[0]]],
      [[rows[0], ["Author", "A", "editable"]]], [[rows[0], ["Author", "A", "occluded"]]]]) {
      page.tables(tables);
      assert.equal((await read()).ok, false);
    }
  });
}

test("browser companion clicks only an exactly labeled Add to Cart control", async () => {
  const page = createPage();
  const review = await page.send("ui_read_screen");
  const result = await page.send("add_to_cart", {
    _cartReview: review.cartReviewToken,
    item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 20,
  });
  assert.equal(result.ok, true);
  assert.equal(result.clicked, true);
  assert.equal(result.item, "iPhone 15 Pro Max 256GB");
  assert.equal(page.clickCount(), 1);
  const replay = await page.send("add_to_cart", {
    _cartReview: review.cartReviewToken, item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 20,
  });
  assert.equal(replay.ok, false);
  assert.equal(page.clickCount(), 1);
});

test("cart clicks require the same inspected tab and unchanged visible offer", async () => {
  for (const pageScript of [script, firefoxScript]) {
    for (const change of ["tab", "price", "url", "generic", "quantity"]) {
      const page = createPage("Add to Cart", pageScript);
      page.changePrice("INR 2,499");
      const review = await page.send("ui_read_screen");
      assert.ok(review.cartReviewToken);
      const target = change === "tab" ? createPage("Add to Cart", pageScript) : page;
      if (change === "tab") {
        target.changePrice("INR 2,499");
        await target.send("ui_read_screen");
      }
      if (change === "price") page.changePrice("INR 3,999");
      if (change === "url") page.changeUrl("https://shop.example/other");
      const result = await target.send(change === "generic" ? "ui_click" : "add_to_cart", {
        item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 20,
        quantity: change === "quantity" ? 2 : 1, _cartReview: review.cartReviewToken,
      });
      assert.equal(result.ok, false, change);
      assert.equal(target.clickCount(), 0);
    }
  }
});

test("Edge and Firefox companions expose and refuse disabled cart controls", async () => {
  for (const pageScript of [script, firefoxScript]) {
    for (const options of [{ disabled: true }, { ariaDisabled: "true" }]) {
      const page = createPage("Add to Cart", pageScript, options);
      const snapshot = await page.send("ui_read_screen");
      assert.equal(snapshot.visibleElements.find((row) => row.name === "Add to Cart").enabled, false);
      const result = await page.send("add_to_cart", {
        item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 20,
      });
      assert.equal(result.ok, false);
      assert.match(result.error, /disabled or unavailable/i);
      assert.equal(page.clickCount(), 0);
    }
  }
});

test("browser companion refuses a coordinate whose visible label does not match", async () => {
  const page = createPage("Buy Now");
  const result = await page.send("add_to_cart", {
    item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 20,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /does not match the visible button label/i);
  assert.equal(page.clickCount(), 0);
});

test("generic browser clicks refuse final purchase and send controls", async () => {
  for (const pageScript of [script, firefoxScript]) {
    for (const buttonText of ["Pay Now", "Send", "Reply", "Submit", "Publish"]) {
      const page = createPage(buttonText, pageScript);
      const result = await page.send("ui_click", { buttonText, x: 20, y: 20 });
      assert.equal(result.ok, false, `${buttonText} should use its protected action`);
      assert.match(result.error, /owner approval|protected submit_order/i);
      assert.equal(page.clickCount(), 0);

      const approvedPage = createPage(buttonText, pageScript);
      const approved = await approvedPage.send("ui_click", {
        buttonText, x: 20, y: 20, _ownerApproved: true,
      });
      if (/^(?:pay now|submit)$/i.test(buttonText)) {
        assert.equal(approved.ok, false, "purchase controls stay on the reviewed order action");
        assert.equal(approvedPage.clickCount(), 0);
      } else {
        assert.equal(approved.ok, true, `${buttonText} should work after owner approval`);
        assert.equal(approvedPage.clickCount(), 1);
      }
    }
  }
});

test("browser order submission requires server approval and reports an unverified click", async () => {
  for (const pageScript of [script, firefoxScript]) {
    const params = {
      store: "Example Store",
      item: "Headphones, black",
      quantity: 1,
      total: "INR 2,499 including delivery",
      deliverySummary: "Home address ending 1234",
      paymentSummary: "Visa ending 1234",
      buttonText: "Place order",
      x: 20,
      y: 20,
    };
    const page = createPage("Place order", pageScript);
    const pending = await page.send("submit_order", params);
    assert.equal(pending.ok, false);
    assert.match(pending.error, /owner approval/i);
    assert.equal(page.clickCount(), 0);

    const approvedPage = createPage("Place order", pageScript);
    const submitted = await approvedPage.send("submit_order", { ...params, _ownerApproved: true });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.clicked, true);
    assert.equal(submitted.verified, false);
    assert.match(submitted.note, /purchase is not confirmed yet/i);
    assert.equal(approvedPage.clickCount(), 1);

    const invalidPayment = createPage("Place order", pageScript);
    const refused = await invalidPayment.send("submit_order", {
      ...params, paymentSummary: "4111 1111 1111 1111", _ownerApproved: true,
    });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /masked payment summary/i);
    assert.equal(invalidPayment.clickCount(), 0);
  }
});

test("Edge and Firefox browser companions perform requested double-clicks and reject unsupported clicks", async () => {
  for (const pageScript of [script, firefoxScript]) {
    const page = createPage("Open menu", pageScript);
    const result = await page.send("ui_click", { buttonText: "Open menu", x: 20, y: 20, double: true });
    assert.equal(result.ok, true);
    assert.equal(page.clickCount(), 2);
    assert.equal(page.doubleClickCount(), 1);

    const rightClick = createPage("Open menu", pageScript);
    const refused = await rightClick.send("ui_click", { buttonText: "Open menu", x: 20, y: 20, button: "right" });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /left-clicks only/);
    assert.equal(rightClick.clickCount(), 0);
  }
});

test("browser companions prevent double-click cart additions", async () => {
  for (const pageScript of [script, firefoxScript]) {
    const page = createPage();
    const result = await page.send("add_to_cart", {
      item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 20, double: true,
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /single click/);
    assert.equal(page.clickCount(), 0);
  }
});
