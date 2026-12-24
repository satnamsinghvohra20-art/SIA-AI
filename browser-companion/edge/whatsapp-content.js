(() => {
if (typeof location !== "undefined" && location.origin !== "https://web.whatsapp.com") return;
const api = globalThis.browser || globalThis.chrome;
const version = api.runtime.getManifest?.().version || "current";
if (window.__siaWhatsAppCompanionInstalled === version) return;
window.__siaWhatsAppCompanionInstalled = version;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function isVisible(el) { return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
function whatsappSignedOut() {
  const loginUI = document.querySelectorAll('#link-device-instructions-list, [data-testid="qrcode"], [data-testid="qrcode-container"], [aria-label="Scan this QR code to link a device"]');
  return [...loginUI].some(isVisible);
}
function requireWhatsAppLogin() {
  if (whatsappSignedOut()) {
    throw new Error("WhatsApp Web is signed out. Link your phone in the existing WhatsApp tab, then retry. No message was sent.");
  }
}
function normalizeMessage(value) {
  return String(value || "").normalize("NFC").replace(/[\u200b\u200e\u200f\u2060\ufeff]/g, "").replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").trim();
}
function composer() {
  const footer = document.querySelector("#main footer");
  if (!footer) return null;
  const fields = [...footer.querySelectorAll('[contenteditable="true"]')].filter(isVisible);
  return fields.length === 1 ? fields[0] : null;
}
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 15000);
  while (Date.now() < end) { const value = fn(); if (value) return value; await sleep(100); }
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
function findContactSearchField(root = document) {
  const fields = [...root.querySelectorAll('input,textarea,[role="textbox"],[contenteditable="true"]')].filter(isVisible);
  const directoryField = fields.find((el) => /search\s+name,?\s*number\s+or\s+@username/i.test([
    el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("data-testid"),
  ].filter(Boolean).join(" ")));
  if (directoryField) return directoryField;
  return fields.find((el) => {
    const label = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("data-testid")].filter(Boolean).join(" ");
    return /search|contact|new chat/i.test(label);
  });
}
function findContactDirectoryField(root = document) {
  const fields = [...root.querySelectorAll('input,textarea,[role="textbox"],[contenteditable="true"]')].filter(isVisible);
  return fields.find((el) => /search\s+name,?\s*number\s+or\s+@username/i.test([
    el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("data-testid"),
  ].filter(Boolean).join(" ")));
}
function findChatListSearchField(root = document) {
  const fields = [...root.querySelectorAll('input,textarea,[role="textbox"],[contenteditable="true"]')].filter(isVisible);
  return fields.find((el) => /search\s+or\s+start\s+a\s+new\s+chat/i.test([
    el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("data-testid"),
  ].filter(Boolean).join(" ")));
}
function contactDirectoryRoot() {
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(isVisible);
  if (dialogs.length) return dialogs[0];
  const field = findContactDirectoryField();
  if (!field) return null;
  let root = field.parentElement;
  for (let depth = 0; root && depth < 10; depth += 1, root = root.parentElement) {
    const controls = [...root.querySelectorAll('[data-testid="cell-frame-container"],[role="listitem"],[role="row"],button,[role="button"]')].filter(isVisible);
    if (controls.length >= 4) return root;
  }
  return null;
}
function normalizeContactName(value) {
  return String(value || "").normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u2060\ufeff\ufe0e\ufe0f]/g, "")
    .replace(/[\p{Extended_Pictographic}\u200d]/gu, "")
    .trim().replace(/\s+/g, " ").toLocaleLowerCase();
}
function normalizeWhatsAppNumber(value) {
  const raw = String(value || "").normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits.length >= 7 && digits.length <= 15 ? digits : null;
  if (digits.startsWith("00") && digits.length >= 9 && digits.length <= 17) digits = digits.slice(2);
  else if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
  else if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) digits = `91${digits.slice(1)}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}
function isPhoneLike(value) {
  const raw = String(value || "").normalize("NFKC")
    .replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-").trim();
  return /^\+?[\d\s().-]+$/.test(raw);
}
function contactRowsFor(name, root) {
  const expected = normalizeContactName(name);
  const numeric = /^\+?\d{7,15}$/.test(expected);
  const selector = '[data-testid="cell-frame-container"],[role="listitem"],[role="row"],button,[role="button"]';
  const matching = [...new Set([...root.querySelectorAll(selector)])]
    .filter(isVisible)
    .filter((row) => {
      const labels = [row.getAttribute("aria-label"), ...[...row.querySelectorAll("[title]")].map((el) => el.getAttribute("title")), String(row.innerText || "").split("\n")[0]];
      return labels.some(value => numeric ? phoneTitleMatches(value, expected) : normalizeContactName(value) === expected);
    });
  // WhatsApp exposes the same contact as both a list row and a nested
  // accessible button. Collapse nested matches, but keep separate rows with
  // the same displayed name ambiguous.
  const distinctRows = matching.filter((row) => !matching.some((other) => other !== row && row.contains?.(other)));
  const actionable = distinctRows.map((row) => {
    if (row.matches('button,[role="button"],[data-testid="cell-frame-container"]')) return row;
    return row.querySelector('button,[role="button"],[data-testid="cell-frame-container"]') || row;
  });
  return [...new Set(actionable)];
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
function writeSearchField(field, value) {
  if (field.isContentEditable) {
    fill(field, value);
    return;
  }
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(field, value); else field.value = value;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}
function contactMatches(name, rows) {
  return { contact: name, ambiguous: rows.length > 1, matches: rows.length > 1 ? [...new Set(rows.map(() => name))] : [name] };
}
async function searchContactNames(field, candidates, getRoot, waitMs) {
  const originalQuery = field.isContentEditable ? field.innerText : field.value;
  try {
    for (const name of candidates) {
      writeSearchField(field, name);
      const rows = await waitFor(() => {
        const root = getRoot();
        const matches = root ? contactRowsFor(name, root) : [];
        return matches.length ? matches : null;
      }, waitMs);
      if (rows?.length) return contactMatches(name, rows);
    }
    return null;
  } finally {
    writeSearchField(field, originalQuery || "");
  }
}
function exactContactRows(name) {
  const directory = contactDirectoryRoot();
  const root = directory || document.querySelector("#pane-side");
  if (!root) return [];
  return contactRowsFor(name, root).map((row) => ({ row, name: String(name || "").trim() }));
}
async function resolveContact(candidates) {
  requireWhatsAppLogin();
  const names = [...new Set((Array.isArray(candidates) ? candidates : [])
    .map((value) => String(value || "").trim()).filter(Boolean))].slice(0, 8);
  if (!names.length) return { contact: "", ambiguous: false, matches: [] };

  // Search the current chat list first. A saved contact may already have a
  // conversation but not appear in WhatsApp's New chat directory.
  const chatList = document.querySelector("#pane-side");
  if (chatList) {
    for (const name of names) {
      const rows = contactRowsFor(name, chatList);
      if (rows.length) return contactMatches(name, rows);
    }
    const chatSearch = findChatListSearchField();
    if (chatSearch) {
      const result = await searchContactNames(chatSearch, names, () => document.querySelector("#pane-side"), 350);
      if (result) return result;
    }
  }

  const field = await openContactSearch();
  if (!field) throw new Error("Could not open WhatsApp contact search.");
  const result = await searchContactNames(field, names, () => contactDirectoryRoot() || document.querySelector("#pane-side"), 500);
  return result || { contact: "", ambiguous: false, matches: [] };
}
async function openContactSearch() {
  requireWhatsAppLogin();
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find(isVisible);
  const existingDirectoryField = findContactDirectoryField(dialog || document);
  if (existingDirectoryField) return existingDirectoryField;
  let field = dialog ? findContactSearchField(dialog) : null;
  if (field) return field;

  const controls = [...document.querySelectorAll('button,[role="button"],[tabindex="0"],[data-testid]')].filter(isVisible);
  // Use New chat's directory so saved contacts outside the recent chat list
  // are searchable as well.
  const newChat = controls.find((el) => /new.?chat|new.?conversation|start.?new.?chat/i.test(controlLabel(el)));
  if (newChat) {
    newChat.click();
    field = await waitFor(() => findContactDirectoryField() || (() => {
      const currentDialog = [...document.querySelectorAll('[role="dialog"]')].find(isVisible);
      return currentDialog ? findContactSearchField(currentDialog) : null;
    })(), 3000);
    if (field) return field;
  }

  field = findContactSearchField();
  if (field) return field;

  // Some WhatsApp layouts expose only the Search button before New chat.
  const search = controls.find((el) => /(?:\bsearch\b|search[-_ ]?(?:outline|icon))/i.test(controlLabel(el)));
  if (search) {
    search.click();
    field = await waitFor(findContactSearchField, 2500);
    if (field) return field;
  }
  return null;
}
async function chooseContact(name) {
  const matchingRows = () => exactContactRows(name).map((match) => match.row);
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
  const previousQuery = field.isContentEditable ? field.innerText : field.value;
  try {
    writeSearchField(field, name);
    rows = await waitFor(() => {
      const matches = matchingRows();
      if (matches.length > 1) throw new Error("More than one WhatsApp contact is named " + name + ". Use a phone number to choose the right person.");
      return matches.length ? matches : null;
    }, 15000);
    if (!rows) throw new Error("WhatsApp contact " + name + " was not found; no message was sent.");
    await activateContactRow(rows[0]);
  } finally {
    // Do not overwrite a new search, or write to a control recycled as the
    // message composer when WhatsApp closed its directory.
    const query = field.isContentEditable ? field.innerText : field.value;
    if (field.isConnected !== false && field !== composer() && query === name &&
        (field === findChatListSearchField() || field === findContactDirectoryField())) {
      writeSearchField(field, previousQuery || "");
    }
  }
}
function activeChat() {
  const header = document.querySelector("#main header, [data-testid='conversation-info-header']");
  if (!header) return {};
  // A group subtitle can list the requested person. Only the conversation
  // title identifies the destination, never a member list or toolbar label.
  const title = header.querySelector('[data-testid="conversation-info-header-chat-title"]');
  const buttons = [...header.querySelectorAll('button,[role="button"]')].filter(isVisible);
  const labeled = (el, label) => ["aria-label", "title"].some(attr =>
    (el.getAttribute(attr) || "").trim().toLowerCase().startsWith(label));
  const info = buttons.find(el => labeled(el, "contact info"));
  const group = buttons.some(el => labeled(el, "group info"));
  const value = normalizeMessage(title?.innerText || info?.innerText || header.innerText)
    .split("\n")[0].replace(/\s+/g, " ").trim().toLocaleLowerCase();
  return { header, title: value, info, group };
}
function activeRecipientMatches(expected) {
  const { title, group } = activeChat();
  const name = String(expected || "").trim().toLocaleLowerCase();
  if (!title || !name) return false;
  if (isPhoneLike(name)) return !group && phoneTitleMatches(title, name);
  return title === name;
}

// Read the identity block immediately below Contact info. A direct-chat URL
// can still refer to a previous chat. Messages, group members and About text
// are never evidence of the active recipient.
function contactHeading() {
  return [...document.querySelectorAll('h1,h2,h3,[role="heading"]')].find(el =>
    isVisible(el) && /^contact info$/i.test(el.innerText.trim()) &&
    !el.closest('#main,#pane-side,[role="row"],[role="listitem"]'));
}
function contactPanel(heading, title) {
  if (!heading || heading.isConnected === false || !isVisible(heading)) return null;
  let close;
  for (let root = heading.parentElement; root && root !== document.body; root = root.parentElement) {
    if (root.querySelector("#main,#pane-side")) break;
    close ||= [...root.querySelectorAll('button,[role="button"]')].find(el =>
      isVisible(el) && /^close$/i.test(el.getAttribute("aria-label") || el.title || ""));
    const lines = normalizeMessage(root.innerText).split(/\n+/).map(line =>
      line.trim().replace(/\s+/g, " ").toLocaleLowerCase()).filter(Boolean);
    if (lines[0] !== "contact info" || lines.length < 3) continue;
    if (lines[1] !== title) return null;
    const phone = lines[2].normalize("NFKC").replace(/[\u061c\u2066-\u2069]/g, "");
    if (!/^\+[\d().\s-]+$/.test(phone)) return null;
    return { phone, close };
  }
  return null;
}
async function inspectNumber(number) {
  const chat = activeChat();
  const field = composer();
  const sameChat = () => {
    const current = activeChat();
    return current.header === chat.header && current.title === chat.title && !current.group &&
      field && composer() === field;
  };
  if (activeRecipientMatches(number)) {
    return { matches: () => sameChat() && activeRecipientMatches(number), source: "chat title" };
  }
  if (!chat.info || !chat.title || chat.group || !field || isPhoneLike(chat.title.replace(/\s*\(you\)$/i, ""))) return null;
  let heading = contactHeading();
  const opened = !heading;
  if (opened) {
    chat.info.click();
    heading = await waitFor(contactHeading, 1800);
  }
  if (!heading) return null;
  const panel = await waitFor(() => contactPanel(heading, chat.title), 1200);
  const close = () => {
    if (!opened || !sameChat() || contactHeading() !== heading) return;
    const button = panel?.close || heading.closest("header")?.querySelector('[aria-label="Close"]');
    if (button && isVisible(button)) button.click();
  };
  if (!panel || !sameChat()) {
    close();
    return null;
  }
  return {
    source: "Contact info", close,
    matches: () => sameChat() && contactHeading() === heading &&
      phoneTitleMatches(contactPanel(heading, chat.title)?.phone, number),
  };
}
function draftPresent() {
  const footer = document.querySelector("#main footer");
  if (!footer) return false;
  const field = composer();
  return !field || Boolean(normalizeMessage(field.innerText)) ||
    Boolean(footer.querySelector?.('[data-testid="quoted-message"],[data-testid="media-preview"]'));
}
function savedNumberResult(field) {
  // Scope candidates to the New chat drawer, never the normal sidebar,
  // messages, or unrelated buttons. The row is only a navigation hint.
  for (let root = field.parentElement; root && root !== document.body; root = root.parentElement) {
    if (root.querySelector?.("#main,#pane-side")) break;
    const rows = [...root.querySelectorAll('[role="listitem"],[role="row"],[role="gridcell"],[data-testid="cell-frame-container"]')]
      .filter(isVisible);
    const distinct = rows.filter(row => !rows.some(other => row !== other && row.contains(other)));
    if (!distinct.length) continue;
    if (distinct.length !== 1) return null;
    const row = distinct[0];
    return row.closest('[role="button"],button,[data-testid="cell-frame-container"]') || row.querySelector('[role="button"],button') || row;
  }
  return null;
}
async function openNumberInPage(number) {
  const before = activeChat();
  const unchanged = () => {
    const current = activeChat();
    return !draftPresent() && before.header === current.header && before.title === current.title;
  };
  if (!unchanged() || contactHeading() || findContactDirectoryField()) {
    throw new Error("WhatsApp has a draft or a panel open. I left it untouched.");
  }
  const recent = document.querySelector("#pane-side");
  const rows = recent ? contactRowsFor("+" + number, recent) : [];
  let target = rows.length === 1 ? rows[0] : null;
  if (!target) {
    const newChat = [...document.querySelectorAll('button,[role="button"],[tabindex="0"],[data-testid]')]
      .find(el => isVisible(el) && /^new chat$/i.test(el.getAttribute("aria-label") || el.title || ""));
    if (!newChat) return false;
    newChat.click();
    const field = await waitFor(findContactDirectoryField, 1200);
    if (!field) return false;
    const query = () => normalizeMessage(field.isContentEditable ? field.innerText : field.value);
    if (query() || !unchanged() || field === composer()) throw new Error("The WhatsApp chat or search changed. Nothing was sent.");
    const phone = "+" + number;
    writeSearchField(field, phone);
    await sleep(250);
    target = await waitFor(() => savedNumberResult(field), 1600);
    if (!unchanged() || field.isConnected === false || query() !== phone || field === composer()) {
      throw new Error("The WhatsApp chat or search changed. Nothing was sent.");
    }
    if (!target) {
      writeSearchField(field, "");
      return false;
    }
  }
  if (!unchanged()) throw new Error("The WhatsApp chat or draft changed. Nothing was sent.");
  target.click();
  await waitFor(() => composer() && (activeChat().title !== before.title || activeChat().header !== before.header), 1600);
  return true;
}
async function checkNumber(number, select) {
  requireWhatsAppLogin();
  if (!/^[1-9]\d{6,14}$/.test(number)) throw new Error("Enter the full number with its country code.");
  if (draftPresent()) return { occupied: true, matches: false };
  const start = activeChat();
  let proof = await inspectNumber(number);
  try {
    if (select && !proof?.matches()) {
      proof?.close?.();
      proof = null;
      await waitFor(() => !contactHeading(), 600);
      if (start.header !== activeChat().header || start.title !== activeChat().title) {
        throw new Error("The WhatsApp chat changed during verification. Nothing was sent.");
      }
      if (!await openNumberInPage(number)) return { matches: false, canNavigate: true, occupied: draftPresent() };
      proof = await inspectNumber(number);
      if (!proof?.matches()) throw new Error("I couldn't confirm the full number in the selected WhatsApp chat. Nothing was typed or sent.");
    }
    return { matches: Boolean(proof?.matches()), source: proof?.source, occupied: draftPresent() };
  } finally {
    proof?.close?.();
    if (proof?.close && contactHeading()) await waitFor(() => !contactHeading(), 600);
  }
}
function phoneTitleMatches(value, name) {
  const digits = name.replace(/\D/g, "");
  // WhatsApp appends "(You)" to the full number of the self-chat.
  // Ignore only that suffix and formatting marks. Never compare just the
  // last digits, a subtitle, a saved name or the requested navigation URL.
  const phoneTitle = String(value || "").normalize("NFKC").trim().replace(/[\u200e\u200f\u061c\u2066-\u2069]/g, "")
    .replace(/[‐‑‒–—−﹘﹣－]/g, "-")
    .replace(/\s*\(you\)\s*$/i, "").trim();
  return digits.length >= 7 && /^\+?[\d().\s-]+$/.test(name) &&
    /^\+?[\d().\s-]+$/.test(phoneTitle) && phoneTitle.replace(/\D/g, "") === digits;
}
function bubbleId(row) {
  return row.getAttribute("data-id") || row.closest("[data-id]")?.getAttribute("data-id")
    || row.querySelector("[data-id]")?.getAttribute("data-id");
}
function bubbleText(row) {
  const body = row.querySelector('[data-testid="msg-text"], [data-pre-plain-text] .selectable-text, .selectable-text.copyable-text');
  // Rendering can wrap words across lines. The editable draft is checked
  // separately, preserving the user's original spaces and newlines.
  return normalizeMessage((body || row).innerText).replace(/\s+/g, " ");
}
function sentStatus(row) {
  const labels = [...row.querySelectorAll("[data-icon], [data-testid], [aria-label]")].flatMap(el =>
    ["data-icon", "data-testid", "aria-label"].map(key => (el.getAttribute(key) || "").trim()));
  if (labels.some(value => /^(?:msg-(?:time|error)|pending|sending|failed|not sent)$/i.test(value))) return false;
  return labels.some(value => /^(?:msg-(?:check|dblcheck)(?:-ack)?|sent|delivered|read)$/i.test(value));
}
function sendControl() {
  const footer = document.querySelector("#main footer");
  if (!footer) return null;
  return [...footer.querySelectorAll('button,[role="button"]')].filter(isVisible)
    .find(el => !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
      (/^send$/i.test(el.getAttribute("aria-label") || el.title || "") || el.querySelector('[data-icon="send"]')));
}
async function send(params) {
  requireWhatsAppLogin();
  const expected = normalizeMessage(params.message);
  if (!expected) throw new Error("Message cannot be empty.");
  // A phone number may have been supplied specifically to disambiguate
  // identical display names. Never fall back to that name in this case.
  const recipient = String(params.number || params.to || "").trim();
  if (!recipient) throw new Error("A WhatsApp recipient is required.");
  const number = params.number && /^[1-9]\d{6,14}$/.test(recipient) ? recipient : normalizeWhatsAppNumber(recipient);
  if ((params.number && !number) || (isPhoneLike(recipient) && !number)) {
    throw new Error("Use a complete WhatsApp number with its country code. No message was typed or sent.");
  }
  if (!number && !activeRecipientMatches(recipient)) {
    if (normalizeMessage(composer()?.innerText)) throw new Error("A draft is open in WhatsApp. I left that chat untouched.");
    await chooseContact(recipient);
    const selected = await waitFor(() => activeRecipientMatches(recipient), 5000);
    if (!selected) throw new Error("WhatsApp did not open the requested chat. No message was typed or sent.");
  }
  const field = await waitFor(() => composer() && activeChat().title && composer());
  if (!field) throw new Error("Could not find WhatsApp's message field.");
  if (normalizeMessage(field.innerText)) throw new Error("The WhatsApp message field contains an existing draft. It was left untouched.");
  const proof = number ? await inspectNumber(number) : { matches: () => activeRecipientMatches(recipient) };
  try {
    if (!proof?.matches()) throw new Error("WhatsApp did not open or verify the requested phone number in the chat title or Contact info. Nothing was typed or sent.");
    return await sendVerified(params, field, expected, proof.matches);
  } finally {
    proof?.close?.();
  }
}
async function sendVerified(params, field, expected, matches) {
  if (!matches() || composer() !== field) throw new Error("The open chat changed. Nothing was typed or sent.");
  if (normalizeMessage(field.innerText)) throw new Error("The WhatsApp message field contains an existing draft. It was left untouched.");
  if (!await fillAndVerify(field, params.message)) {
    const actualLength = Array.from(normalizeMessage(field.innerText)).length;
    const expectedLength = Array.from(normalizeMessage(params.message)).length;
    throw new Error(`WhatsApp composer contains ${actualLength} characters but the requested message has ${expectedLength}. Nothing was sent; the draft was left visible so it can be checked safely.`);
  }
  const sendButton = await waitFor(sendControl);
  if (!sendButton) throw new Error("WhatsApp Send button is unavailable; the message was not sent.");
  if (!matches() || composer() !== field || normalizeMessage(field.innerText) !== expected) {
    throw new Error("The WhatsApp chat or draft changed. SIA stopped before clicking Send.");
  }
  const previousOutgoing = new Set(document.querySelectorAll("#main .message-out"));
  const previousIds = new Set([...previousOutgoing].map(bubbleId).filter(Boolean));
  const expectedMessage = expected.replace(/\s+/g, " ");
  const matching = row => bubbleText(row) === expectedMessage;
  const oldCount = [...previousOutgoing].filter(matching).length;
  sendButton.click();
  const verified = await waitFor(() => {
    if (!matches()) return false;
    const rows = [...document.querySelectorAll("#main .message-out")];
    const latest = rows.at(-1);
    if (!latest || !isVisible(latest)) return false;
    const id = bubbleId(latest);
    // A virtualized conversation may reuse a bubble element for a new ID.
    // When there is no ID, require both a fresh row and a higher match count.
    if (id ? previousIds.has(id) : previousOutgoing.has(latest) || rows.filter(matching).length <= oldCount) return false;
    return matching(latest) && sentStatus(latest);
  }, 12000);
  if (!verified) throw new Error("WhatsApp may have sent the message, but SIA could not verify it in the chat. Check the conversation before retrying to avoid a duplicate.");
  return { sent: true, verified: true };
}
let busy = false;
api.runtime.onMessage.addListener((message, sender, respond) => {
  if (window.__siaWhatsAppCompanionInstalled !== version) return false;
  if (message && message.type === "SIA_WA_READY") {
    const ready = document.readyState !== "loading" && (whatsappSignedOut()
      || !!document.querySelector("#pane-side") || !!document.querySelector("#main footer"));
    respond({ ready, version });
    return false;
  }
  if (message?.type === "SIA_WA_CHECK_NUMBER") {
    if (busy) {
      respond({ occupied: true, matches: false });
      return false;
    }
    busy = true;
    checkNumber(String(message.number || ""), message.select === true).finally(() => { busy = false; })
      .then(respond, error => respond({ error: error.message }));
    return true;
  }
  if (message?.type === "SIA_WA_SEND" || message?.type === "SIA_WA_RESOLVE_CONTACT") {
    const sending = message.type === "SIA_WA_SEND";
    const empty = sending ? { sent: false, verified: false } : { contact: "", ambiguous: false, matches: [] };
    if (busy) {
      respond({ ...empty, error: "WhatsApp is handling another request. Wait for its result before retrying." });
      return false;
    }
    busy = true;
    const operation = sending ? send(message.params) : resolveContact(message.candidates);
    operation.finally(() => { busy = false; }).then(respond, error => respond({ ...empty, error: error.message }));
    return true;
  }
});

})();

