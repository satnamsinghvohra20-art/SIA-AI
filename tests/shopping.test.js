const test = require("node:test");
const assert = require("node:assert/strict");

const ui = require("../server/deviceControl/handlers/uiControl");
const shopping = require("../server/deviceControl/handlers/shopping");

test("add_to_cart clicks only a recognized visible cart button and does not claim verification", async (t) => {
  const originalClick = ui.click;
  const originalReadScreen = ui.readScreen;
  const clicks = [];
  ui.click = async (position) => { clicks.push(position); return { clicked: position }; };
  ui.readScreen = async () => ({ visibleElements: [{ name: "Add to Cart", role: "Button", x: 420, y: 740 }] });
  t.after(() => { ui.click = originalClick; ui.readScreen = originalReadScreen; });

  const result = await shopping.addToCart({
    store: "Example Store",
    item: "Headphones, black, 1 unit",
    quantity: 1,
    buttonText: "Add to Cart",
    x: 420,
    y: 740,
  });
  assert.equal(result.success, true);
  assert.match(result.note, /verify the item and quantity/);
  assert.deepEqual(clicks, [{ x: 420, y: 740 }]);
});

test("add_to_cart refuses to click if the live screen no longer has the exact button", async (t) => {
  const originalClick = ui.click;
  const originalReadScreen = ui.readScreen;
  let clicked = false;
  ui.click = async () => { clicked = true; return { clicked: true }; };
  ui.readScreen = async () => ({ visibleElements: [{ name: "Buy Now", role: "Button", x: 420, y: 740 }] });
  t.after(() => { ui.click = originalClick; ui.readScreen = originalReadScreen; });
  await assert.rejects(shopping.addToCart({
    store: "Example Store", item: "Headphones", buttonText: "Add to Cart", x: 420, y: 740,
  }), /Could not verify the visible/);
  assert.equal(clicked, false);
});

test("add_to_cart refuses an exact but disabled cart control", async (t) => {
  const originalClick = ui.click;
  const originalReadScreen = ui.readScreen;
  let clicked = false;
  ui.click = async () => { clicked = true; return { clicked: true }; };
  ui.readScreen = async () => ({ visibleElements: [{ name: "Add to Cart", role: "Button", enabled: false, x: 420, y: 740 }] });
  t.after(() => { ui.click = originalClick; ui.readScreen = originalReadScreen; });
  await assert.rejects(shopping.addToCart({
    store: "Example Store", item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 420, y: 740,
  }), /Could not verify the visible/);
  assert.equal(clicked, false);
});

test("add_to_cart rejects unrelated button text", async () => {
  await assert.rejects(
    shopping.addToCart({ store: "Example Store", item: "Headphones", buttonText: "Buy Now", x: 1, y: 2 }),
    /not an Add to Cart/,
  );
});

test("add_to_cart does not click when asked for multiple units or an invalid zero quantity", async (t) => {
  const originalClick = ui.click;
  const originalReadScreen = ui.readScreen;
  let clicked = false;
  ui.click = async () => { clicked = true; return { clicked: true }; };
  ui.readScreen = async () => ({ visibleElements: [{ name: "Add to Cart", role: "Button", x: 40, y: 50 }] });
  t.after(() => { ui.click = originalClick; ui.readScreen = originalReadScreen; });

  await assert.rejects(shopping.addToCart({
    store: "Example Store", item: "Headphones", quantity: 2, buttonText: "Add to Cart", x: 40, y: 50,
  }), /did not click Add to Cart.*only add one unit/i);
  await assert.rejects(shopping.addToCart({
    store: "Example Store", item: "Headphones", quantity: 0, buttonText: "Add to Cart", x: 40, y: 50,
  }), /Quantity must be a whole number/);
  assert.equal(clicked, false);
});

test("submit_order is approval-gated and accepts only masked payment summaries", async (t) => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const originalClick = ui.click;
  const originalReadScreen = ui.readScreen;
  const originalRiskyHandler = ACTIONS.submit_order.handler;
  const originalHostEnv = {
    RAILWAY_SERVICE_ID: process.env.RAILWAY_SERVICE_ID,
    RAILWAY_PUBLIC_DOMAIN: process.env.RAILWAY_PUBLIC_DOMAIN,
    RENDER: process.env.RENDER,
  };
  delete process.env.RAILWAY_SERVICE_ID;
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  const clicks = [];
  ui.click = async (position) => { clicks.push(position); return { clicked: position }; };
  ui.readScreen = async () => ({ visibleElements: [{ name: "Place order", role: "Button", x: 500, y: 800 }] });
  t.after(() => {
    ui.click = originalClick;
    ui.readScreen = originalReadScreen;
    ACTIONS.submit_order.handler = originalRiskyHandler;
    for (const [key, value] of Object.entries(originalHostEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const params = {
    store: "Example Store",
    item: "Headphones, black",
    quantity: 1,
    total: "INR 2,499 including delivery",
    deliverySummary: "Home address ending 1234",
    paymentSummary: "Visa ending 1234",
    buttonText: "Place order",
    x: 500,
    y: 800,
  };
  const pending = await executeAction("submit_order", params);
  assert.equal(pending.needsConfirmation, true);
  assert.equal(clicks.length, 0, "no purchase click should happen before approval");
  const submitted = await executeAction("submit_order", params, { confirmed: true });
  assert.equal(submitted.ok, true);
  assert.equal(submitted.result.clicked, true);
  assert.equal(submitted.result.verified, false);
  assert.match(submitted.result.note, /purchase is not confirmed yet/i);
  assert.deepEqual(clicks, [{ x: 500, y: 800 }]);

  await assert.rejects(
    shopping.submitOrder({ ...params, paymentSummary: "4111 1111 1111 1111" }),
    /masked payment summary/,
  );
});

test("shopping instructions go to the tool-using agent instead of claiming a search page is an order", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  for (const instruction of [
    "add headphones to my cart on Amazon",
    "find the lowest price for headphones then add it to my cart",
    "search everywhere and tell me the less price then add to cart",
    "find the least price for a phone and add it to the cart",
    "compare prices for headphones and add the cheapest option to cart",
    "search for a cheaper phone, then add that to my basket",
    "buy headphones on Flipkart",
    "place an order for headphones",
    "open Amazon and order headphones",
  ]) {
    const result = await tryFastDispatch(instruction);
    assert.equal(result.matched, false, instruction);
    assert.equal(result.deferredForApproval, true, instruction);
  }
});
