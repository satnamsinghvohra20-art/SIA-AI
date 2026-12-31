(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (globalThis.__siaPageActionsReady) return;
  globalThis.__siaPageActionsReady = true;

  const MAX_ROWS = 160;
  const MAX_ROW_TEXT = 2200;
  const VISIBLE_MONEY = /(?:₹|\bINR\b|\bRs\.?\s*|\$|\bUSD\b|€|£|¥)\s*[\d,.]+|[\d,.]+\s*(?:INR|USD|EUR|GBP)\b/i;
  const FINAL_ACTION = /\b(?:send(?:\s+(?:message|email|now|reply))?|reply|submit|post|publish|share|place\s+(?:your\s+)?order|checkout|check\s+out|pay(?:\s+now)?|buy\s+now|order\s+now|complete\s+purchase|confirm(?:\s+(?:order|purchase|payment))?|delete|remove\s+account|transfer\s+money)\b/i;
  const PURCHASE_ACTION = /\b(?:place\s+(?:your\s+)?order|submit(?:\s+order)?|pay(?:\s+now)?|buy\s+now|order\s+now|complete\s+purchase|confirm\s+(?:order|purchase|payment)|checkout|check\s+out)\b/i;
  const SUBMIT_BUTTON = /^(?:place\s+(?:your\s+)?order|submit\s+order|confirm\s+order|complete\s+(?:the\s+)?(?:order|purchase)|pay\s+now|order\s+now)$/i;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const CART_BUTTON = /^add\s+(?:to\s+)?(?:the\s+)?(?:cart|basket|bag|shopping bag)$/i;
  let cartReview = null;

  function visible(element) {
    if (!(element instanceof Element)) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < innerHeight && rect.left < innerWidth;
  }

  function label(element) {
    const value = element.getAttribute("aria-label") || element.getAttribute("title")
      || element.innerText || element.textContent || element.getAttribute("placeholder") || "";
    return String(value).replace(/\s+/g, " ").trim().slice(0, MAX_ROW_TEXT);
  }

  function point(element) {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  }

  function readScreen() {
    const rows = [];
    const seen = new Set();
    const push = (element, role = "Text", text = label(element)) => {
      if (!visible(element) || !text) return;
      const name = String(text).replace(/\s+/g, " ").trim().slice(0, MAX_ROW_TEXT);
      if (name.length < 2 || seen.has(name)) return;
      seen.add(name);
      const isControl = element.matches("button,[role='button'],input[type='submit'],input[type='button'],a[href]");
      const enabled = !isControl || !(element.disabled === true
        || element.getAttribute("aria-disabled") === "true"
        || element.matches(":disabled"));
      rows.push({ name, role, ...(isControl ? { enabled } : {}), ...point(element) });
    };

    // Keep a visible cart item's title, price and quantity together even
    // when the store renders them in separate elements. Never join across
    // rows or read form fields, hidden text or recommendations.
    const cartHeading = /^(?:(?:your|my|the)\s+)?(?:shopping\s+)?(?:cart|basket|bag)(?:$|\s*[:(]|\s+\d+\s+items?\b|\s+(?:items|contents|summary)\b)/i;
    const cartHeads = [...document.querySelectorAll("h1,h2,[role='heading']")]
      .filter(element => visible(element) && cartHeading.test(label(element)));
    if (cartHeads.length) {
      for (const heading of cartHeads) push(heading, "Heading");
      const cartItems = document.querySelectorAll([
        '[data-testid*="cart-item"]', '[data-testid*="cartItem"]', '[data-qa="cart-item"]',
        '[data-cart-item]', '.cart-item', '.cartItem', '.cart-line-item', '.sc-list-item',
        '[role="listitem"]', 'main li', 'main tr',
      ].join(","));
      for (const item of cartItems) {
        if (rows.length >= MAX_ROWS - 30) break;
        if (!visible(item) || item.closest('[hidden],[aria-hidden="true"],aside,[data-saved-for-later]')) continue;
        const text = [];
        const collect = node => {
          if (node.nodeType === 3) { text.push(node.nodeValue); return; }
          if (!(node instanceof Element) || node.matches('input,textarea,select,script,style,[contenteditable],[hidden],[aria-hidden="true"]') ||
              !visible(node)) return;
          for (const child of node.childNodes) collect(child);
        };
        collect(item);
        const line = text.join(" ").replace(/\s+/g, " ").trim();
        if (line.length > MAX_ROW_TEXT || !/\b(?:qty|quantity|count)\s*[:#-]?\s*\d+\b/i.test(line)
            || /\b(?:saved for later|add to (?:cart|basket|bag))\b/i.test(line)) continue;
        push(item, "Cart item", line);
      }
    }

    const cardSelectors = [
      '[data-component-type="s-search-result"]', "article", '[role="article"]',
      '[data-testid*="product"]', '[data-qa*="product"]', '[class*="product-card"]',
      '[class*="productCard"]', ".MjjYud", "a[href*='/dp/']", "a[href*='/gp/product/']", "a[href*='/p/']",
    ];
    for (const selector of cardSelectors) {
      for (const element of document.querySelectorAll(selector)) {
        const text = label(element);
        if (text.length >= 24 && VISIBLE_MONEY.test(text)) push(element, "Product/result listing", text);
        if (rows.length >= MAX_ROWS - 30) break;
      }
      if (rows.length >= MAX_ROWS - 30) break;
    }

    // On a product page, return the visible product title, price, delivery,
    // seller, and cart controls together. Input values and hidden DOM are never read.
    const headings = [...document.querySelectorAll("h1")].filter(visible).slice(0, 3);
    const priceSelectors = [
      '[itemprop="price"]', ".a-price .a-offscreen", '[class*="price"]',
      '[id*="price"]', '[data-testid*="price"]',
    ].join(",");
    const priceTexts = [...document.querySelectorAll(priceSelectors)]
      .filter(visible).map(label).filter((text) => text && VISIBLE_MONEY.test(text)).slice(0, 8);
    const deliverySelectors = '[id*="delivery"], [class*="delivery"], [data-testid*="delivery"]';
    const deliveryTexts = [...document.querySelectorAll(deliverySelectors)]
      .filter(visible).map(label).filter((text) => text.length < 500).slice(0, 4);
    const sellerSelectors = '#merchant-info, [id*="seller"], [class*="seller"], [data-testid*="seller"]';
    const sellerTexts = [...document.querySelectorAll(sellerSelectors)]
      .filter(visible).map(label).filter((text) => text.length < 300).slice(0, 3);
    const availabilitySelectors = '[id*="availability"], [class*="availability"], [data-testid*="availability"], [id*="stock"], [class*="stock"], [data-testid*="stock"]';
    const unavailableText = /\b(?:out\s+of\s+stock|sold\s+out|currently\s+unavailable|temporarily\s+unavailable|discontinued|not\s+available)\b/i;
    const availabilityTexts = [...document.querySelectorAll(`${availabilitySelectors}, [role='status'], [aria-live], p, li`)]
      .filter(visible).map(label).filter((text) => text.length < 300 && unavailableText.test(text)).slice(0, 5);
    if (headings.length && (priceTexts.length || deliveryTexts.length || availabilityTexts.length)) {
      const contextText = [...headings.map(label), ...priceTexts, ...deliveryTexts, ...sellerTexts, ...availabilityTexts]
        .filter(Boolean).join(" | ").slice(0, MAX_ROW_TEXT);
      push(headings[0], "Product details", contextText);
    } else {
      for (const heading of [...document.querySelectorAll("h1,h2,h3")].filter(visible).slice(0, 12)) {
        push(heading, "Heading");
      }
    }

    for (const element of document.querySelectorAll("button,[role='button'],input[type='submit'],input[type='button'],a[href]")) {
      if (rows.length >= MAX_ROWS) break;
      const text = label(element);
      if (text) push(element, element.matches("a[href]") ? "Link" : "Button", text);
    }

    if (rows.length === 0) {
      for (const element of document.querySelectorAll("main p, main li, main h1, main h2, main h3, [role='main'] p, [role='main'] li")) {
        if (rows.length >= MAX_ROWS) break;
        push(element, "Text");
      }
    }

    return {
      title: document.title,
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      visibleElements: rows.slice(0, MAX_ROWS),
      note: "Only visible page labels/listings and control names were read. Form field values were not collected. Coordinates are CSS pixels relative to the page viewport.",
    };
  }

  function getTarget(x, y) {
    const px = Number(x);
    const py = Number(y);
    if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) {
      throw new Error("The requested browser position is outside the visible page. Read the page again before clicking.");
    }
    const hit = document.elementFromPoint(px, py);
    const target = hit?.closest("button,[role='button'],input[type='submit'],input[type='button'],a[href]");
    if (!target || !visible(target)) throw new Error("No visible button or link is at that position. Read the page again before clicking.");
    return target;
  }

  function click(params, requireCart = false, protectedOrder = false) {
    if (String(params.button || "left").toLowerCase() !== "left") {
      throw new Error("Browser page controls currently support left-clicks only.");
    }
    if (requireCart && params.double === true) {
      throw new Error("Add to Cart must be a single click to avoid adding the item twice.");
    }
    const target = getTarget(params.x, params.y);
    const actualLabel = label(target);
    const expected = String(params.buttonText || "").replace(/\s+/g, " ").trim();
    if (!expected || actualLabel.toLowerCase() !== expected.toLowerCase()) {
      throw new Error("The control at that position does not match the visible button label. Read the page again before clicking.");
    }
    if (target.disabled === true || target.getAttribute("aria-disabled") === "true" || target.matches(":disabled")) {
      throw new Error(`The visible “${actualLabel}” control is disabled or unavailable. SIA did not click it.`);
    }
    if (requireCart && !CART_BUTTON.test(actualLabel)) {
      throw new Error("The visible control is not an Add to Cart, Add to Basket, or Add to Bag button.");
    }
    if (!requireCart && CART_BUTTON.test(actualLabel)) throw new Error("Use the dedicated add_to_cart action for this button.");
    if (requireCart) {
      const review = cartReview;
      cartReview = null;
      if (Number(params.quantity ?? 1) !== 1) throw new Error("Only one item can be added at a time.");
      if (!review || review.token !== params._cartReview || review.screen !== JSON.stringify(readScreen())) {
        throw new Error("This tab or its visible product details changed. Inspect the product again before adding it.");
      }
    }
    if (!requireCart && !protectedOrder && PURCHASE_ACTION.test(actualLabel)) {
      throw new Error("Purchase controls must use the protected submit_order action so SIA can review the item, total, delivery, and payment before approval.");
    }
    if (!requireCart && FINAL_ACTION.test(actualLabel) && params._ownerApproved !== true) {
      throw new Error("This submit/send control requires owner approval before SIA can click it.");
    }
    target.click();
    if (params.double === true) {
      target.click();
      target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }));
    }
    return { clicked: true, buttonText: actualLabel, x: Number(params.x), y: Number(params.y), double: params.double === true };
  }

  // Only the requested fields, together in one visible table. Do not
  // concatenate unrelated rows or collect form fields and hidden text.
  function readTable(fields, tableName) {
    if (!Array.isArray(fields) || !fields.length || fields.length > 10 ||
        fields.some(field => typeof field !== "string" || !field.trim() || field.length > 64)) {
      throw new Error("Specify up to ten table field names.");
    }
    const clean = text => String(text || "").replace(/\s+/g, " ").trim();
    const key = text => clean(text).replace(/:$/, "").toLowerCase();
    const wanted = fields.map(key);
    if (new Set(wanted).size !== fields.length) throw new Error("Use distinct table field names.");
    function shown(cell) {
      if (!visible(cell) || cell.closest('[hidden],[aria-hidden="true"],[inert],form,[contenteditable]') ||
          cell.querySelector('input,select,textarea,[contenteditable],table,[hidden],[aria-hidden="true"]')) return false;
      const { x, y } = point(cell);
      return cell.contains(document.elementFromPoint(x, y));
    }
    const candidates = [];
    for (const table of document.querySelectorAll("table")) {
      if (!visible(table)) continue;
      if (tableName) {
        const before = table.previousElementSibling;
        const heading = before?.matches("h1,h2,h3,h4,h5,h6") ? before : null;
        const names = [table.caption?.innerText, table.getAttribute("aria-label"), heading?.innerText];
        if (!names.some(name => key(name) === key(tableName))) continue;
      }
      const found = new Map();
      for (const row of table.rows) {
        if (row.cells.length !== 2 || !visible(row)) continue;
        const [labelCell, valueCell] = row.cells;
        if (!shown(labelCell) || !shown(valueCell)) continue;
        const name = key(labelCell.innerText);
        if (!wanted.includes(name)) continue;
        const value = clean(valueCell.innerText);
        if (found.has(name)) throw new Error("A requested label occurs twice. Show a single matching row.");
        if (value && value.length <= MAX_ROW_TEXT) found.set(name, value);
      }
      if (wanted.every(name => found.has(name))) candidates.push(found);
    }
    if (candidates.length > 1) throw new Error("More than one table matches. Specify its heading.");
    if (!candidates.length) throw new Error("I couldn't verify every requested field in one visible table. Scroll the rows into view and retry.");
    return { fields: fields.map((name, i) => ({ name, value: candidates[0].get(wanted[i]) })) };
  }

  async function run(action, params = {}) {
    if (action === "ui_read_screen") {
      if (params.titleOnly || params.tableFields) {
        cartReview = null;
        return params.titleOnly ? { title: document.title } : readTable(params.tableFields, params.tableName);
      }
      const screen = readScreen();
      const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      cartReview = { token, screen: JSON.stringify(screen) };
      return { ...screen, cartReviewToken: cartReview.token };
    }
    if (action !== "add_to_cart") cartReview = null;
    if (action === "ui_click") return click(params, false);
    if (action === "add_to_cart") {
      const result = click(params, true);
      await sleep(700);
      return { ...result, item: params.item, note: "Clicked the visible cart control. Read the updated page or cart to verify the item was added." };
    }
    if (action === "submit_order") {
      const required = ["store", "item", "total", "deliverySummary", "paymentSummary", "buttonText"];
      for (const key of required) {
        if (typeof params[key] !== "string" || !params[key].trim()) throw new Error(`${key} is required before submitting an order.`);
      }
      if (params._ownerApproved !== true) throw new Error("Owner approval is required before submitting an order.");
      if (!SUBMIT_BUTTON.test(params.buttonText.trim())) throw new Error("The visible control is not a recognized final order button.");
      const quantity = params.quantity === undefined ? 1 : Number(params.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw new Error("Quantity must be a whole number from 1 to 99.");
      if (/(?:\b(?:cvv|cvc|security code)\s*:?\s*\d{3,4}\b)|(?<!\d)(?:\d[ -]?){13,19}(?!\d)/i.test(params.paymentSummary)) {
        throw new Error("Use a masked payment summary only; never include a card number or security code.");
      }
      const result = click(params, false, true);
      await sleep(700);
      return {
        ...result,
        store: params.store,
        item: params.item,
        quantity,
        total: params.total,
        verified: false,
        note: "Clicked the approved final-order control. The purchase is not confirmed yet; read the updated page for the store's order confirmation before reporting completion.",
      };
    }
    if (action === "ui_scroll") {
      const direction = params.direction === "up" ? -1 : params.direction === "down" ? 1 : 0;
      const amount = Math.max(1, Math.min(8, Math.round(Number(params.amount) || 3)));
      if (!direction) throw new Error("Choose up or down before scrolling.");
      const before = window.scrollY;
      window.scrollBy({ top: direction * amount * 360, behavior: "instant" });
      const pixels = (window.scrollY - before) * direction;
      if (!Number.isFinite(pixels) || pixels <= 0) {
        throw new Error("The page did not move. It may be at the edge or use a separate scrolling panel.");
      }
      return { scrolled: { direction: direction < 0 ? "up" : "down", amount, pixels } };
    }
    if (action === "ui_type") {
      const text = typeof params.text === "string" ? params.text : "";
      const target = document.activeElement;
      if (!text || !target || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable)) {
        throw new Error("Focus a visible text field first. SIA will not read existing field values.");
      }
      const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter && target instanceof HTMLInputElement || setter && target instanceof HTMLTextAreaElement) setter.call(target, text);
      else target.textContent = text;
      target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      return { typed: true, characterCount: text.length };
    }
    if (action === "ui_press_key") {
      const key = String(params.key || "").trim();
      if (!["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
        throw new Error("This browser action supports Enter, Escape, Tab, and arrow keys only.");
      }
      const target = document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      return { pressed: key, synthetic: true, note: "The page received synthetic keyboard events, not physical key input." };
    }
    throw new Error("This browser action is not supported by SIA Companion.");
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== "SIA_PAGE_ACTION") return false;
    if (message.expectedUrl && (location.href !== message.expectedUrl || document.hidden)) {
      sendResponse({ ok: false, error: "The page changed or is no longer visible. No action ran." });
      return false;
    }
    if (message.expectedUrl) {
      const status = globalThis.performance?.getEntriesByType?.("navigation")?.[0]?.responseStatus;
      const code = status || (/^403 forbidden$/i.test(document.title.trim()) ? 403 : 0);
      if (code >= 400 && code <= 599) {
        sendResponse({ ok: false, error: `The website returned HTTP ${code}. I stopped before using the error page.` });
        return false;
      }
      if (/^client challenge$/i.test(document.title.trim())) {
        sendResponse({ ok: false, error: "Website verification is still pending. Check the open tab before retrying." });
        return false;
      }
    }
    Promise.resolve(run(message.action, message.params || {}))
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "The browser action failed." }));
    return true;
  });
})();
