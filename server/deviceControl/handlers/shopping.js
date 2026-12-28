const ui = require("./uiControl");

const ADD_BUTTON_PATTERN = /^add\s+(?:to\s+)?(?:the\s+)?(?:cart|basket|bag|shopping bag)$/i;
const SUBMIT_BUTTON_PATTERN = /^(?:place\s+(?:your\s+)?order|submit\s+order|confirm\s+order|complete\s+(?:the\s+)?(?:order|purchase)|pay\s+now|order\s+now)$/i;

function requiredText(params, key, label) {
  const value = typeof params?.[key] === "string" ? params[key].trim() : "";
  if (!value) throw new Error(`${label} is required.`);
  return value;
}

function validateCoordinates(params) {
  const x = Number(params?.x);
  const y = Number(params?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 10000 || y > 10000) {
    throw new Error("A valid on-screen button position is required. Read the screen again and retry.");
  }
  return { x, y };
}

async function clickVisibleButton(params, buttonText, outcome) {
  const requested = validateCoordinates(params);
  const screen = await ui.readScreen();
  const expected = String(buttonText).replace(/\s+/g, " ").trim().toLowerCase();
  const candidates = (Array.isArray(screen?.visibleElements) ? screen.visibleElements : [])
    .filter((element) => String(element?.name || "").replace(/\s+/g, " ").trim().toLowerCase() === expected)
    .filter((element) => /^(?:button|hyperlink)$/i.test(String(element?.role || "")))
    .filter((element) => element?.enabled !== false && element?.disabled !== true)
    .map((element) => ({
      x: Number(element.x),
      y: Number(element.y),
      distanceSquared: (Number(element.x) - requested.x) ** 2 + (Number(element.y) - requested.y) ** 2,
    }))
    .filter((element) => Number.isFinite(element.x) && Number.isFinite(element.y)
      && Math.abs(element.x - requested.x) <= 72 && Math.abs(element.y - requested.y) <= 72)
    .sort((left, right) => left.distanceSquared - right.distanceSquared);
  if (!candidates.length) {
    throw new Error(`Could not verify the visible “${buttonText}” control at the requested position. Read the screen again before retrying.`);
  }
  const { x, y } = candidates[0];
  const clickResult = await ui.click({ x, y });
  return {
    success: true,
    clicked: true,
    buttonText,
    position: clickResult?.clicked || { x, y },
    note: outcome,
  };
}

async function addToCart(params = {}) {
  const store = requiredText(params, "store", "Store");
  const item = requiredText(params, "item", "Product");
  const buttonText = requiredText(params, "buttonText", "Visible Add to Cart button label");
  if (!ADD_BUTTON_PATTERN.test(buttonText)) {
    throw new Error("The visible control is not an Add to Cart, Add to Basket, or Add to Bag button.");
  }
  const quantity = Number(params.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new Error("Quantity must be a whole number from 1 to 99.");
  }
  if (quantity !== 1) {
    throw new Error("I did not click Add to Cart. SIA can only add one unit per action until it can set and verify the cart quantity.");
  }
  return clickVisibleButton(
    params,
    buttonText,
    `Clicked the cart button for 1 × ${item} on ${store}. Read the updated screen/cart and verify the item and quantity before reporting success.`,
  );
}

async function submitOrder(params = {}) {
  const store = requiredText(params, "store", "Store");
  const item = requiredText(params, "item", "Product");
  const total = requiredText(params, "total", "Visible order total, including delivery and taxes");
  const deliverySummary = requiredText(params, "deliverySummary", "Delivery address summary");
  const paymentSummary = requiredText(params, "paymentSummary", "Masked payment method summary");
  const buttonText = requiredText(params, "buttonText", "Visible final order button label");
  if (!SUBMIT_BUTTON_PATTERN.test(buttonText)) {
    throw new Error("The visible control is not a recognized final order submission button.");
  }
  if (/(?:\b(?:cvv|cvc|security code)\s*:?\s*\d{3,4}\b)|(?<!\d)(?:\d[ -]?){13,19}(?!\d)/i.test(paymentSummary)) {
    throw new Error("Use only a masked payment summary, such as 'Visa ending 1234'; never include card or security-code details.");
  }
  const quantity = Number(params.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new Error("Quantity must be a whole number from 1 to 99.");
  }
  const result = await clickVisibleButton(
    params,
    buttonText,
    `Clicked the approved final-order button for ${quantity} × ${item} at ${store} for ${total}. The purchase is not confirmed yet; inspect the updated screen for the store's order confirmation before reporting completion.`,
  );
  return { ...result, verified: false };
}

module.exports = { addToCart, submitOrder, ADD_BUTTON_PATTERN, SUBMIT_BUTTON_PATTERN };
