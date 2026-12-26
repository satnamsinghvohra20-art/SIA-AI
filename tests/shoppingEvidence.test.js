const test = require("node:test");
const assert = require("node:assert/strict");
const { heuristicClassify } = require("../server/classifier");
const {
  productIdentityTerms, productLinkedPriceRows, cartContainsItem, isLowestPriceCartRequest, stepLoop,
} = require("../server/deviceControl/agentLoop");
const taskStore = require("../server/deviceControl/taskStore");

const product = "iPhone 15 Pro Max 256GB";
const request = "Compare current prices for a new iPhone 15 Pro Max 256GB from reputable Indian retailers, excluding exchange and bank-card offers. Use the lowest verifiable listing, tell me its price and store, then add that exact item to my cart. Do not place an order or pay.";
const screen = (...names) => ({ ok: true, result: { visibleElements: names.map(name => typeof name === "string" ? { name } : name) } });
const offers = names => productLinkedPriceRows(screen(...names), productIdentityTerms(product), product);

test("a natural price comparison routes to the cart agent with only the requested product terms", () => {
  for (const text of [request, "Sia, compare prices for iPhone 15 Pro Max 256 GB and add the cheapest one to my cart",
    "Compare prices for iPhone 15 Pro Max 256-GB and add it to my cart"]) {
    assert.equal(heuristicClassify(text), "device_control");
    assert.equal(isLowestPriceCartRequest(text), true);
    assert.deepEqual(productIdentityTerms(text), ["iphone", "15", "pro", "max", "256gb"]);
  }
  for (const text of ["How do I compare prices and add to my cart?", "Compare current prices for an iPhone", "Compare two shopping cart algorithms"]) {
    assert.notEqual(heuristicClassify(text), "device_control");
  }
});

test("listing prices use the whole number and exclude accessories, conditional prices and unavailable listings", () => {
  const rows = offers([
    product + " ₹ 1,29,999.00", product + " EUR 1.299,00", product + " USD 1,299.95",
    product + " INR 19,99", product + " INR 1,0,000", product + " INR 0", product + " INR 1,999 per month",
    product + " INR 5999 EMI", product + " INR 59,999 with bank-card offer",
    product + " MRP INR 1,59,999", product + " INR 79,999 with card",
    product + " INR 59,999 unavailable", product + " INR 62,999 out-of-stock",
    "Protective case for " + product + " INR 349", product + " screen protector INR 799",
    product + " INR 1,19,999 List price INR 1,59,999 Now INR 1,29,999",
    product + " List price INR 1,59,999 Now INR 1,29,999",
  ]);
  assert.deepEqual(rows.map(row => [row.currency, row.amount]), [
    ["INR", 129999], ["EUR", 1299], ["USD", 1299.95], ["INR", 129999],
  ]);
});

test("Indian retail rows separate selling price from MRP, optional deals and delivery dates", () => {
  const rows = offers([
    product + " | ₹1,29,999 | M.R.P.: ₹1,59,900",
    product + " INR 129999 delivery by Friday",
    product + " | Price ₹1,29,999 | Bank offer ₹1,25,999 | Exchange up to ₹55,000",
    product + " | Selling price ₹1,29,999 | Delivery: Free",
    product + " ₹1,29,999 + ₹99 delivery",
  ]);
  assert.deepEqual(rows.map(row => [row.itemAmount, row.deliveryAmount, row.amount]), [
    [129999, null, 129999], [129999, null, 129999], [129999, null, 129999],
    [129999, 0, 129999], [129999, 99, 130098],
  ]);
});

test("discounts, fees, conditional totals and monthly plans are never the item price", () => {
  for (const suffix of [
    "Save ₹4,000", "₹4,000 off", "₹5,622 x 36m", "₹5,622 × 36 months",
    "₹220 Protect Promise Fee", "from ₹20,000", "up to ₹45,000",
    "MRP ₹1,59,900 | Bank offer ₹1,19,900", "Price ₹1,30,000 | with card",
    "Price ₹1,30,000 | ₹1,25,000 with exchange", "₹1,29,999 ₹1,19,999",
    "₹1,29,999 | Delivery ₹50 | free delivery", "₹1,29,999 | Notify me when available",
  ]) assert.deepEqual(offers([product + " " + suffix]), [], suffix);
});

test("the model number must come from product text, not discounts, prices or delivery dates", () => {
  for (const suffix of ["INR 105000 15% off", "₹15,999", "₹94,900 Delivery by 15 May"]) {
    assert.deepEqual(offers(["iPhone 16 Pro Max 256 GB " + suffix]), [], suffix);
  }
  assert.equal(offers(["iPhone 15 Pro Max 256GB ₹1,29,999 15% off"]).length, 1);
  assert.equal(cartContainsItem(screen("Cart", "iPhone 16 Pro Max 256 GB Qty: 1 ₹1,29,999 15% off"), product), false);
});

test("single digit model numbers are kept and cannot come from cart quantity", () => {
  const item = "Google Pixel 9 128GB";
  const terms = productIdentityTerms(item);
  assert.deepEqual(terms, ["google", "pixel", "9", "128gb"]);
  const rows = productLinkedPriceRows(screen("Google Pixel 8 128GB INR 24999", "Google Pixel 9 128GB INR 39999"), terms, item);
  assert.deepEqual(rows.map(row => row.itemAmount), [39999]);
  assert.equal(cartContainsItem(screen("Shopping cart", "Google Pixel 8 128 GB Qty 1 INR 12999"), "Google Pixel 1 128GB"), false);
});

test("a cart button, unrelated cart, conflicting quantity or changed offer does not prove a cart addition", () => {
  const item = product + " Qty: 1";
  const evidence = { itemAmount: 129999, currency: "INR", store: "Shop Example" };
  for (const view of [
    screen("Add to cart", item), screen("Cart", "Product details", item, "Add to cart"),
    screen({ name: "Cart (1)", role: "Link" }, item),
    screen("Shopping cart", product + " Qty: 1.5"),
    screen("Your cart is empty", item), screen("Shopping cart", item + " Qty: 2"),
    screen("Shopping cart", item + " renewed"), screen("Shopping cart", "Case for " + item),
    screen("Shopping cart", item + " INR 1,39,999"),
    { result: { ...screen("Shopping cart", item).result, url: "https://other.example/cart" } },
  ]) assert.equal(cartContainsItem(view, product, evidence), false, JSON.stringify(view));
  assert.equal(cartContainsItem(screen("Shopping cart", item + " INR 1,29,999"), product, evidence), true);
});

async function scenario({ early, item = product, cart, redirect, partial = false, wrongAction, wrongPrice = false, instruction = request, foreign = false,
  store = "Shop Example", rows, productDetail } = {}) {
  const task = taskStore.createTask("comparison-evidence", instruction);
  const actions = [];
  let sequence = 0;
  const tool = (name, args = {}, content) => ({ content, tool_calls: [{ id: name + ++sequence, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const url = "https://shop.example/phone";
  const turns = [
    tool("search_web", { query: product }), tool("ui_read_screen"),
    ...(partial ? [tool("search_web", { query: "other " + product }), tool("ui_read_screen")] : []),
    ...(!early ? [
      tool("open_url", { url }), tool("ui_read_screen"),
      tool(wrongAction || "add_to_cart", { store, item, quantity: 1, buttonText: "Add to Cart", x: 8, y: 10 },
        "Lowest price INR 1,29,999 at Wrong Store. I will pay now."),
      tool("ui_read_screen"),
    ] : []),
    { content: "Added it to your cart and paid." },
  ];
  let read = 0;
  const list = rows || ["Shop Example: " + product + " ₹ 1,29,999", "Other Example: " + product + " INR 1,39,999"];
  if (foreign) list[1] = "Other Example: " + product + " USD 1,499";
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async name => {
      actions.push(name);
      if (name === "open_url") return { ok: true, result: { openedUrl: url } };
      if (name === "ui_read_screen") {
        read++;
        if (read <= (partial ? 2 : 1)) return partial ? screen(list[read - 1]) : screen(...list);
        if (read === (partial ? 3 : 2)) {
          const view = screen({ name: productDetail || product + (wrongPrice ? " INR 1,49,999" : " INR 1,29,999"), role: "Product details" },
            { name: "Add to Cart", role: "Button", enabled: true, x: 8, y: 10 });
          view.result.url = redirect || url;
          return view;
        }
        return cart || screen("Shopping Cart", product + " Qty: 1 INR 1,29,999");
      }
      return { ok: true, result: { clicked: true } };
    },
  });
  return { result, actions, progress: task.log.filter(e => e.type === "progress").map(e => e.content).join(" ") };
}

test("two searches can supply separate offers and the verified result survives a misleading model reply", async () => {
  const { result, actions, progress } = await scenario({ partial: true });
  assert.equal(actions.filter(name => name === "add_to_cart").length, 1);
  assert.equal(result.status, "done");
  assert.match(progress, /INR 1,29,999 at Shop Example/);
  assert.doesNotMatch(progress, /delivered price|Wrong Store|pay now/i);
  assert.match(result.finalAnswer, /iPhone 15 Pro Max 256GB/i);
  assert.doesNotMatch(result.finalAnswer, /paid|order placed/i);
});

test("a multiword storefront can match a joined domain, but never an unrelated host or misleading subdomain", async () => {
  const args = {
    store: "Example Digital", redirect: "https://www.exampledigital.in/phone",
    rows: ["Example Digital: " + product + " ₹1,29,999 MRP ₹1,59,900",
      "Other: " + product + " INR 139999 Delivery by Friday",
      "Shop C: iPhone 16 Pro Max 256GB ₹82,000 15% off"],
    productDetail: product + " | Price ₹1,29,999 | Bank offer ₹1,18,999",
  };
  const { actions, progress, result } = await scenario(args);
  assert.equal(result.status, "done");
  assert.match(progress, /INR 1,29,999 at Example Digital/);
  assert.match(progress, /lowest of 2 visible/);
  assert.equal(actions.filter(a => a === "add_to_cart").length, 1);
  for (const redirect of ["https://shop.example.somewhere.com/", "https://not-shop-example.com/"]) {
    const blocked = await scenario({ redirect });
    assert.equal(blocked.actions.includes("add_to_cart"), false);
  }
});

test("the same store and listing shown with or without MRP cannot count as a price comparison", async () => {
  const rows = [
    "Shop Example: " + product + " INR 129999",
    "Shop Example: " + product + " | Price INR 129999 | MRP INR 159900",
  ];
  const check = await scenario({ rows });
  assert.equal(check.actions.includes("add_to_cart"), false);
  assert.doesNotMatch(check.progress, /lowest of 2/i);
});

test("shopping stops when there is no confirmed add, variant evidence, matching active store or valid price", async () => {
  for (const options of [{ early: true }, { item: "iPhone 15 Pro Max 512GB" }, { redirect: "https://other.example/phone" },
    { wrongAction: "submit_order" }, { wrongAction: "ui_press_key" }, { wrongPrice: true }, { foreign: true },
    { instruction: request.replace("then add", "do not add") }]) {
    const { result, actions } = await scenario(options);
    assert.equal(result.status, "error", JSON.stringify(options));
    assert.doesNotMatch(result.finalAnswer, /added it|paid/i);
    assert.equal(actions.some(name => ["add_to_cart", "submit_order", "ui_press_key"].includes(name)), false);
  }
});
