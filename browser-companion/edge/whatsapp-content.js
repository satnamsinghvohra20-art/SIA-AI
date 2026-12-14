const api = globalThis.browser || globalThis.chrome;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function isVisible(el) { return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
function normalizeMessage(value) {
  return String(value || "").normalize("NFC").replace(/[\u200b\u200e\u200f\u2060\ufeff]/g, "").replace(/\r\n?/g, "\n").replace(/[\t ]+\n/g, "\n").trim();
}
function composer() {
  return [...document.querySelectorAll('[contenteditable="true"]')].filter(isVisible)
    .find((el) => /message/i.test((el.getAttribute("aria-label") || "") + " " + (el.getAttribute("data-tab") || "")));
}
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 15000);
  while (Date.now() < end) { const value = fn(); if (value) return value; await sleep(300); }
  return null;
}
function fill(el, value) {
  el.focus();
  document.execCommand("selectAll", false, null);
  document.execCommand("delete", false, null);
  document.execCommand("insertText", false, value);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
}
async function fillAndVerify(el, value) {
  // send() checks for an empty composer first. Insert exactly once: repeatedly
  // calling execCommand("selectAll") does not reliably select WhatsApp's editor
  // and can append duplicates on every retry.
  el.focus();
  document.execCommand("insertText", false, value);
  const expected = normalizeMessage(value);
  return Boolean(await waitFor(() => normalizeMessage(el.innerText) === expected ? true : null, 2500));
}
function findContactSearchField() {
  const fields = [...document.querySelectorAll('input,textarea,[role="textbox"],[contenteditable="true"]')].filter(isVisible);
  return fields.find((el) => {
    const label = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("data-testid")].filter(Boolean).join(" ");
    return /search|contact|new chat/i.test(label);
  });
}
function controlLabel(el) {
  const labels = [el];
  if (typeof el.querySelectorAll === "function") {
    labels.push(...el.querySelectorAll("[aria-label], [title], [data-testid], [data-icon]"));
  }
  return labels.flatMap((item) => [
    item.getAttribute("aria-label"),
    item.getAttribute("title"),
    item.getAttribute("data-testid"),
    item.getAttribute("data-icon"),
    item.innerText,
  ]).filter(Boolean).join(" ").trim();
}
async function openContactSearch() {
  let field = findContactSearchField();
  if (field) return field;

  // WhatsApp sometimes exposes the Search name only on an SVG/icon inside the
  // clickable control. Include those descendants when resolving its label.
  const controls = [...document.querySelectorAll('button,[role="button"],[tabindex="0"],[data-testid]')].filter(isVisible);
  const search = controls.find((el) => /(?:\bsearch\b|search[-_ ]?(?:outline|icon))/i.test(controlLabel(el)));
  if (search) {
    search.click();
    field = await waitFor(findContactSearchField, 2500);
    if (field) return field;
  }

  const newChat = controls.find((el) => /new.?chat|new.?conversation|start.?new.?chat/i.test(controlLabel(el)));
  if (newChat) {
    newChat.click();
    field = await waitFor(findContactSearchField, 5000);
    if (field) return field;
  }
  return null;
}
async function chooseContact(name) {
  const normalized = (value) => String(value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  const expected = normalized(name);
  const matchingRows = () => {
    // WhatsApp renders regular chats in #pane-side, but contact search results
    // may live in a separate dialog. Search both without matching the whole app.
    const roots = [document.querySelector("#pane-side"), ...document.querySelectorAll('[role="dialog"]')].filter(Boolean);
    const matches = [...new Set(roots.flatMap((root) => [...root.querySelectorAll('[data-testid="cell-frame-container"], [role="listitem"], [role="row"]')]))]
      .filter(isVisible)
      .filter((row) => {
      const labels = [row.getAttribute("aria-label"), ...[...row.querySelectorAll("[title]")].map((el) => el.getAttribute("title")), String(row.innerText || "").split("\n")[0]];
      return labels.some((value) => normalized(value) === expected);
      });
    // Resolve nested accessible wrappers to WhatsApp's actionable chat cell.
    const cells = matches.map((row) => row.matches('[data-testid="cell-frame-container"]')
      ? row : row.querySelector('[data-testid="cell-frame-container"]') || row);
    return [...new Set(cells)];
  };
  const activateContactRow = async (row) => {
    const target = row.matches('[data-testid="cell-frame-container"]')
      ? row : row.querySelector('[data-testid="cell-frame-container"]') || row;
    const activate = (element) => {
      if (!element) return;
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
      element.focus?.();
      const bounds = element.getBoundingClientRect();
      const clientX = bounds.left + Math.max(1, Math.min(bounds.width - 1, bounds.width / 2));
      const clientY = bounds.top + Math.max(1, Math.min(bounds.height - 1, bounds.height / 2));
      const pointer = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX, clientY, pointerId: 1, pointerType: "mouse", isPrimary: true };
      const mouse = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX, clientY };
      element.dispatchEvent(new PointerEvent("pointerover", pointer));
      element.dispatchEvent(new MouseEvent("mouseover", mouse));
      element.dispatchEvent(new PointerEvent("pointerdown", pointer));
      element.dispatchEvent(new MouseEvent("mousedown", mouse));
      element.dispatchEvent(new PointerEvent("pointerup", { ...pointer, buttons: 0 }));
      element.dispatchEvent(new MouseEvent("mouseup", { ...mouse, buttons: 0 }));
      element.dispatchEvent(new MouseEvent("click", { ...mouse, buttons: 0 }));
      element.click();
    };
    activate(target);
    if (await waitFor(() => activeRecipientMatches(name), 1200)) return;
    const listItem = target.matches('[role="listitem"]') ? target : target.closest('[role="listitem"]');
    if (listItem && listItem !== target) {
      activate(listItem);
      if (await waitFor(() => activeRecipientMatches(name), 1200)) return;
    }
    const bounds = target.getBoundingClientRect();
    if (bounds.width > 0 && bounds.height > 0) {
      const hit = document.elementFromPoint(bounds.left + Math.min(bounds.width - 1, bounds.width * 0.5), bounds.top + Math.min(bounds.height - 1, bounds.height * 0.5));
      if (hit && (hit === target || target.contains(hit))) {
        activate(hit);
        hit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
        hit.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      }
    }
  };
  let rows = matchingRows();
  if (rows.length > 1) throw new Error("More than one WhatsApp contact is named " + name + ". Use a phone number to choose the right person.");
  if (rows.length === 1) { await activateContactRow(rows[0]); return; }

  const field = await openContactSearch();
  if (!field) throw new Error("Could not open WhatsApp contact search. Use the Search or New chat control in WhatsApp Web, then retry.");
  if (field.isContentEditable) fill(field, name);
  else {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(field, name); else field.value = name;
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: name }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  rows = await waitFor(() => {
    const matches = matchingRows();
    if (matches.length > 1) throw new Error("More than one WhatsApp contact is named " + name + ". Use a phone number to choose the right person.");
    return matches.length ? matches : null;
  }, 15000);
  if (!rows) throw new Error("WhatsApp contact " + name + " was not found; no message was sent.");
  await activateContactRow(rows[0]);
}
function activeRecipientMatches(expected) {
  const header = document.querySelector("#main header, [data-testid='conversation-info-header']");
  if (!header) return false;
  const name = String(expected || "").trim().toLocaleLowerCase();
  const candidates = [
    ...[...header.querySelectorAll("[title], [aria-label]")].flatMap((el) => [el.getAttribute("title"), el.getAttribute("aria-label")]),
    ...String(header.innerText || "").split("\n")
  ].map((value) => String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase()).filter(Boolean);
  if (candidates.includes(name)) return true;
  const digits = name.replace(/\D/g, "");
  return digits.length >= 7 && candidates.some((value) => value.replace(/\D/g, "").includes(digits));
}
async function send(params) {
  if (!String(params.message || "").trim()) throw new Error("Message cannot be empty.");
  const recipient = String(params.to || "").trim();
  if (!activeRecipientMatches(recipient) && !params.number) {
    await chooseContact(recipient);
    const selected = await waitFor(() => activeRecipientMatches(recipient), 5000);
    if (!selected) throw new Error("WhatsApp did not open the requested chat. No message was typed or sent.");
  } else if (params.number && !await waitFor(() => activeRecipientMatches(recipient), 5000)) {
    throw new Error("The open WhatsApp chat does not match the requested phone number. No message was typed or sent.");
  }
  const field = await waitFor(composer);
  if (!field) throw new Error("Could not find WhatsApp's message field.");
  if (normalizeMessage(field.innerText)) throw new Error("The WhatsApp message field contains an existing draft. It was left untouched.");
  if (!await fillAndVerify(field, params.message)) {
    const actualLength = Array.from(normalizeMessage(field.innerText)).length;
    const expectedLength = Array.from(normalizeMessage(params.message)).length;
    throw new Error(`WhatsApp composer contains ${actualLength} characters but the requested message has ${expectedLength}. Nothing was sent; the draft was left visible so it can be checked safely.`);
  }
  const sendButton = await waitFor(() => [...document.querySelectorAll('button,[role="button"]')].filter(isVisible)
    .find((el) => /^(send)$/i.test(el.getAttribute("aria-label") || el.title || "")));
  if (!sendButton) throw new Error("WhatsApp Send button is unavailable; the message was not sent.");
  sendButton.click();
  const verified = await waitFor(() => [...document.querySelectorAll("#main .message-out")]
    .filter(isVisible).some((el) => normalizeMessage(el.innerText).includes(normalizeMessage(params.message))), 12000);
  if (!verified) throw new Error("WhatsApp did not verify the sent message. Check the chat before retrying.");
  return { sent: true, verified: true };
}
api.runtime.onMessage.addListener((message, sender, respond) => {
  if (message && message.type === "SIA_WA_READY") {
    respond({ ready: document.readyState !== "loading" && !!document.querySelector("#app") });
    return false;
  }
  if (message && message.type === "SIA_WA_SEND") {
    send(message.params).then(respond).catch((error) => respond({ sent: false, verified: false, error: error.message }));
    return true;
  }
});

