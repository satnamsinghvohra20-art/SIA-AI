const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scripts = [
  path.join(__dirname, "..", "browser-companion", "edge", "whatsapp-content.js"),
  path.join(__dirname, "..", "browser-companion", "firefox", "whatsapp-content.js"),
];

function makePage(scriptPath, contactNames = ["Anuj"], {
  directory = false, recentContactNames = contactNames, chatSearchNames = recentContactNames,
  chatSearchQuery = "", nestedDirectoryRows = false, renderOutgoing = (text) => text,
  initialOutgoingMessages = [], statusIcon = "msg-check", reuseMessageId = false, replaceRow = false,
  beforeSend, afterSend, fastClock = false, initialRecipient, signedOut = false, initializing = false,
  whatsappUrl = "https://web.whatsapp.com/",
  profilePhone, profileName = initialRecipient, group = false, initialDraft = "", profileOpen = false,
  cardText, accessibleRows = false, statusLabel = "", secondStatus = "",
} = {}) {
  let onMessage;
  let searchOpen = false;
  let newChatOpen = false;
  let contactSelected = Boolean(initialRecipient);
  let sent = false;
  let outgoingMessages = [];

  class Element {
    constructor({ attributes = {}, text = "", children = [] } = {}) {
      this.attributes = attributes;
      this.innerText = text;
      this.children = children;
      this.parentElement = null;
      this.tagName = "DIV";
      this.offsetWidth = 140;
      this.offsetHeight = 32;
      this.isContentEditable = false;
    }
    getAttribute(name) { return this.attributes[name] || ""; }
    querySelectorAll(selector) {
      if (selector.includes("aria-label") || selector.includes("data-icon") || selector.includes("data-testid") || selector.includes("[title]")) {
        return this.children;
      }
      if (selector.includes("button") || selector.includes("listitem") || selector.includes("row")) return this.children;
      if (selector.includes("cell-frame-container")) return [];
      return [];
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    matches(selector) {
      return (selector.includes("cell-frame-container") && this.getAttribute("data-testid") === "cell-frame-container")
        || (selector.includes("button") && this.tagName === "BUTTON")
        || (selector.includes("listitem") && this.getAttribute("role") === "listitem");
    }
    contains(other) {
      if (other === this) return true;
      return this.children.some((child) => child === other || child.contains?.(other));
    }
    closest() { return null; }
    scrollIntoView() {}
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 10, top: 10, width: 140, height: 32 }; }
    dispatchEvent() { return true; }
    click() {
      if (this === searchButton) searchOpen = true;
      if (this === newChatButton) newChatOpen = true;
      if (contactRows.includes(this) || directoryRows.some(({ button }) => button === this)) {
        contactSelected = true;
        if (initialRecipient) header.innerText = this.innerText;
        newChatOpen = false;
      }
      if (this === sendButton) {
        sent = true;
        const id = reuseMessageId ? 0 : outgoingMessages.length;
        if (replaceRow && outgoingMessages.length) {
          Object.assign(outgoingMessages[0], bubble(composer.innerText, id));
        } else outgoingMessages.push(bubble(composer.innerText, id));
        composer.innerText = "";
        afterSend?.({ header, composer });
      }
    }
  }

  class HTMLInputElement extends Element {
    get value() { return this._value || ""; }
    set value(value) { this._value = value; }
  }
  class HTMLTextAreaElement extends HTMLInputElement {}
  function bubble(text, id) {
    const body = new Element({ text: renderOutgoing(text) });
    const marker = new Element({ attributes: { "data-icon": statusIcon } });
    const row = new Element({ attributes: { "data-id": String(id) }, text: body.innerText + "\n12:45", children: [marker] });
    if (accessibleRows) {
      row.attributes = { role: "row" };
      marker.attributes = { "aria-label": statusLabel };
      if (secondStatus) row.children.push(new Element({ attributes: { "data-icon": secondStatus } }));
      for (const child of row.children) child.closest = selector => selector.includes('[role="row"]') ? row : null;
    }
    row.querySelector = selector => selector.includes("selectable-text") ? body : null;
    return row;
  }
  outgoingMessages = initialOutgoingMessages.map(bubble);
  const searchIcon = new Element({ attributes: { "data-icon": "search" } });
  const searchButton = new Element({ children: [searchIcon] });
  const newChatButton = new Element({ attributes: { "aria-label": "New chat" }, text: "New chat" });
  newChatButton.tagName = "BUTTON";
  const sendButton = new Element({ attributes: { "aria-label": "Send" } });
  const searchField = new HTMLInputElement({ attributes: { "aria-label": "Search or start a new chat" } });
  searchField.value = chatSearchQuery;
  const directorySearchField = new HTMLInputElement({ attributes: { "aria-label": "Search name, number or @username" } });
  const directoryActions = ["New group", "New contact", "New community"].map((name) => {
    const button = new Element({ attributes: { "aria-label": name }, text: name });
    button.tagName = "BUTTON";
    return button;
  });
  const directoryRows = contactNames.map((name) => {
    const button = new Element({ attributes: { "aria-label": name }, text: name });
    button.tagName = "BUTTON";
    if (!nestedDirectoryRows) return { row: button, button };
    const row = new Element({ attributes: { role: "listitem", "aria-label": name }, text: name, children: [button] });
    button.parentElement = row;
    return { row, button };
  });
  const contactRows = recentContactNames.map((name) => new Element({ attributes: { "data-testid": "cell-frame-container" }, text: name }));
  const chatSearchRows = chatSearchNames.map((name) => new Element({ attributes: { "data-testid": "cell-frame-container" }, text: name }));
  const directoryRoot = {
    querySelectorAll(selector) {
      if (selector.includes('[role="gridcell"]')) return newChatOpen && directory && directorySearchField.value
        ? directoryRows.map(({ row }) => row).filter(row => row.getAttribute("role") === "listitem") : [];
      if (selector === 'input,textarea,[role="textbox"],[contenteditable="true"]') return newChatOpen && directory ? [directorySearchField] : [];
      if (selector.includes("cell-frame-container") || selector.includes("listitem") || selector.includes("row") || selector.includes("button")) {
        return newChatOpen && directory ? [...directoryActions, ...directoryRows.flatMap(({ row, button }) => row === button ? [button] : [row, button])] : [];
      }
      return [];
    },
  };
  directorySearchField.parentElement = directoryRoot;
  directoryRows.forEach(({ row, button }) => { row.parentElement = directoryRoot; if (row !== button) button.parentElement = row; });
  directoryActions.forEach((button) => { button.parentElement = directoryRoot; });
  const header = new Element({ text: initialRecipient || "Anuj" });
  const composer = new Element({ attributes: { "aria-label": "Message" } });
  const footer = {
    querySelectorAll(selector) {
      if (selector.includes("contenteditable")) return [composer];
      if (selector.includes("button")) {
        beforeSend?.({ header, composer, panel });
        return [sendButton];
      }
      return [];
    },
  };
  composer.innerText = initialDraft;
  const panel = new Element({ text: cardText || ["Contact info", profileName, profilePhone].join("\n") });
  const heading = new Element({ text: "Contact info" });
  heading.parentElement = panel;
  const close = new Element({ attributes: { "aria-label": "Close" } });
  close.click = () => { profileOpen = false; };
  panel.querySelectorAll = selector => selector.includes("button") ? [close] : [];
  const info = new Element({ attributes: { "aria-label": group ? "Group info" : "Contact info" } });
  info.click = () => { profileOpen = true; };
  header.querySelectorAll = selector => selector.includes("button") && (profilePhone || group) ? [info] : [];
  const sidePane = {
    querySelectorAll: () => (searchField.value ? chatSearchRows : contactRows)
      .filter((row) => row.innerText.toLowerCase().includes(searchField.value.toLowerCase())),
  };
  const document = {
    activeElement: null,
    querySelectorAll(selector) {
      if (selector.startsWith('#link-device-instructions-list')) return signedOut ? [new Element()] : [];
      if (selector.includes('[role="heading"]')) return profileOpen ? [heading] : [];
      if (selector === 'input,textarea,[role="textbox"],[contenteditable="true"]') {
        return [searchField, ...(newChatOpen && directory ? [directorySearchField] : [])];
      }
      if (selector === '[contenteditable="true"]') return [composer];
      if (selector === 'button,[role="button"],[tabindex="0"],[data-testid]') return [searchButton, ...(directory ? [newChatButton] : []), sendButton];
      if (selector === 'button,[role="button"]') return [searchButton, ...footer.querySelectorAll(selector)];
      if (selector === "#main .message-out") return accessibleRows ? [] : outgoingMessages;
      return [];
    },
    querySelector(selector) {
      if (selector === "#app") return new Element();
      if (initializing || signedOut) return null;
      if (selector === "#pane-side") return sidePane;
      if (selector === "#main" && accessibleRows) {
        return {
          querySelectorAll: () => outgoingMessages.flatMap(row => row.children),
          contains: el => outgoingMessages.includes(el),
        };
      }
      if (selector === "#main footer") return footer;
      if (selector.includes("#main header") || selector.includes("conversation-info-header")) return contactSelected ? header : null;
      return null;
    },
    execCommand(command, _showUI, value) {
      if (command === "insertText" && this.activeElement) this.activeElement.innerText += value;
      return true;
    },
  };
  const api = { runtime: {
    getManifest() { return { version: "1.5.11" }; },
    onMessage: { addListener(callback) { onMessage = callback; } },
  } };
  const context = {
    browser: api,
    chrome: api,
    document,
    location: new URL(whatsappUrl),
    window: { PointerEvent: class {}, MouseEvent: class {}, KeyboardEvent: class {} },
    Element,
    HTMLInputElement,
    HTMLTextAreaElement,
    InputEvent: class {},
    Event: class {},
    PointerEvent: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
    setTimeout: fastClock ? (fn) => queueMicrotask(fn) : setTimeout,
    clearTimeout,
    Date: fastClock ? { now: (() => { let time = 0; return () => time += 250; })() } : Date,
    URL,
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(scriptPath, "utf8"), context);

  return {
    ready() {
      return new Promise(resolve => onMessage({ type: "SIA_WA_READY" }, {}, result => resolve(result.ready)));
    },
    readyInfo() {
      return new Promise(resolve => onMessage({ type: "SIA_WA_READY" }, {}, resolve));
    },
    send(params) {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_SEND", params }, {}, resolve));
    },
    checkNumber(number, select = false) {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_CHECK_NUMBER", number, select }, {}, resolve));
    },
    checkName(name, select = false) {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_CHECK_NAME", name, select }, {}, resolve));
    },
    receipts(text = "") {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_RECEIPTS", text }, {}, resolve));
    },
    profileOpen: () => profileOpen,
    draft: () => composer.innerText,
    resolveContacts(candidates) {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_RESOLVE_CONTACT", candidates }, {}, resolve));
    },
    wasSent: () => sent,
    wasContactSelected: () => contactSelected,
    chatSearchQuery: () => searchField.value,
  };
}

for (const scriptPath of scripts) {
  const browser = path.basename(path.dirname(scriptPath));
  test(`${browser} WhatsApp readiness waits for the contact UI or a login prompt`, async () => {
    assert.equal(await makePage(scriptPath, [], { initializing: true }).ready(), false);
    assert.equal(await makePage(scriptPath, [], { signedOut: true }).ready(), true);
    assert.equal(await makePage(scriptPath).ready(), true);
    const info = await makePage(scriptPath).readyInfo();
    assert.equal(info.ready, true);
    assert.equal(info.version, "1.5.11");
  });
  test(`${browser} signed-out WhatsApp blocks lookup and sending before touching a contact`, async () => {
    const page = makePage(scriptPath, ["Anuj"], { signedOut: true });
    const lookup = await page.resolveContacts(["Anuj"]);
    const send = await page.send({ to: "Anuj", message: "Never send this signed-out fixture" });
    for (const result of [lookup, send]) {
      assert.match(result.error, /WhatsApp Web is signed out/);
      assert.match(result.error, /Link your phone/);
    }
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
  });
  test(`${browser} WhatsApp companion finds an icon-only Search button and verifies the exact message`, async () => {
    const page = makePage(scriptPath);
    const result = await page.send({ to: "Anuj", message: "Hey bro, I will be there at 5." });

    assert.equal(result.sent, true);
    assert.equal(result.verified, true);
    assert.equal(page.wasSent(), true);
  });

  test(`${browser} WhatsApp verifies a new bubble despite nonbreaking spaces and line wraps`, async () => {
    const message = "Hi Anuj, this is a test message from SIA.";
    const page = makePage(scriptPath, ["Anuj"], {
      initialOutgoingMessages: [message],
      renderOutgoing: (text) => text.replace(" ", "\u00a0").replace("this is", "this\nis"),
    });
    const result = await page.send({ to: "Anuj", message });

    assert.equal(result.sent, true);
    assert.equal(result.verified, true);
    assert.equal(page.wasSent(), true);
  });

  for (const [label, options] of [
    ["recipient", { beforeSend: ({ header }) => { header.innerText = "Different chat"; } }],
    ["recipient shown only in a group subtitle", { beforeSend: ({ header }) => { header.innerText = "Different group\nAnuj"; } }],
    ["draft", { beforeSend: ({ composer }) => { composer.innerText += " extra"; } }],
    ["line breaks", { beforeSend: ({ composer }) => { composer.innerText = "Hello there"; } }],
  ]) {
    test(`${browser} stops before Send if the ${label} changed`, async () => {
      const page = makePage(scriptPath, ["Anuj"], { ...options, fastClock: true });
      const result = await page.send({ to: "Anuj", message: "Hello\nthere" });
      assert.equal(page.wasSent(), false);
      assert.equal(result.verified, false);
      assert.match(result.error, /changed/i);
    });
  }

  for (const [label, options] of [
    ["partial match", { renderOutgoing: text => "Other " + text }],
    ["rendered copy of an old bubble", { initialOutgoingMessages: ["Hello"], reuseMessageId: true }],
    ["pending clock", { statusIcon: "msg-time" }],
    ["failed send", { statusIcon: "msg-error" }],
    ["unrecognized status", { statusIcon: "" }],
    ["different chat", { afterSend: ({ header }) => { header.innerText = "Different chat"; } }],
  ]) {
    test(`${browser} doesn't confirm a ${label} as a successful send`, async () => {
      const page = makePage(scriptPath, ["Anuj"], { ...options, fastClock: true });
      const result = await page.send({ to: "Anuj", message: "Hello" });
      assert.equal(page.wasSent(), true);
      assert.equal(result.verified, false);
      assert.match(result.error, /before retrying/i);
    });
  }

  test(`${browser} verifies India self-chat labels without accepting a group or a partial number`, async () => {
    const request = { to: "+919876543210", number: "919876543210", message: "Reference 1234" };
    for (const initialRecipient of ["+91 98765 43210 (You)\nMessage yourself", "\u200e+91\u00a098765\u202f43210\u200f (You)", "+91 98765 43210\n(You)"]) {
      const page = makePage(scriptPath, [], { initialRecipient, statusIcon: "msg-dblcheck", fastClock: true });
      assert.equal((await page.checkNumber(request.number)).matches, true);
      assert.equal(page.wasSent(), false);
      const result = await page.send(request);
      assert.equal(result.verified, true, result.error);
      assert.equal(page.wasSent(), true);
    }
    for (const initialRecipient of ["+91 98765 43211 (You)", "Friends\n+91 98765 43210 (You)", "9876543210 (You)", "Group +91 98765 43210 (You)"]) {
      const page = makePage(scriptPath, [], { initialRecipient, fastClock: true });
      assert.equal((await page.checkNumber(request.number)).matches, false);
      assert.equal((await page.send(request)).verified, false);
      assert.equal(page.wasSent(), false);
    }
  });
  test(`${browser} never searches contacts for a phone number, even with the legacy in-page selection flag`, async () => {
    const target = { to: "+919876543210", number: "919876543210", message: "Fixture only", selectInPage: true };
    const options = { fastClock: true };
    const page = makePage(scriptPath, ["+91 98765 43210 (You)"], options);
    const sent = await page.send(target);
    assert.equal(sent.verified, false);
    assert.match(sent.error, /could not find WhatsApp's message field/i);
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
    const directory = makePage(scriptPath, ["+91 98765 43210 (You)"], { ...options, directory: true, recentContactNames: [] });
    const found = await directory.send(target);
    assert.equal(found.verified, false);
    assert.equal(directory.wasContactSelected(), false);
    assert.equal(directory.wasSent(), false);
    for (const names of [["+91 98765 43211"], ["Team\n+91 98765 43210"], ["9876543210"], ["+91 98765 43210", "+919876543210"]]) {
      const wrong = makePage(scriptPath, names, options);
      assert.equal((await wrong.send(target)).verified, false);
      assert.equal(wrong.wasSent(), false);
    }
  });
  test(`${browser} a recycled row needs a new message ID, the exact text and a receipt`, async () => {
    for (const [reuseMessageId, statusIcon] of [[false, "msg-dblcheck"], [true, "read"], [false, "pending"]]) {
      const page = makePage(scriptPath, ["Anuj"], { initialRecipient: "Anuj", initialOutgoingMessages: ["Before"],
        replaceRow: true, reuseMessageId, statusIcon, fastClock: true });
      const result = await page.send({ to: "Anuj", message: "Fixture only" });
      assert.equal(result.verified, !reuseMessageId && statusIcon === "msg-dblcheck");
    }
  });
  test(`${browser} a phone number must match the whole number in the header`, async () => {
    const exact = makePage(scriptPath, [], { initialRecipient: "+91 98765 43210", statusIcon: "msg-dblcheck", fastClock: true });
    const verified = await exact.send({ to: "+919876543210", message: "Hello" });
    assert.equal(verified.verified, true, verified.error);
    assert.equal(exact.wasSent(), true);

    const page = makePage(scriptPath, [], { initialRecipient: "+91 1234567890", fastClock: true });
    const result = await page.send({ to: "1234567", number: "1234567", message: "Hello" });
    assert.equal(page.wasSent(), false);
    assert.equal(result.verified, false);
  });
  test(`${browser} normalizes formatted and local Indian numbers before checking the WhatsApp chat`, async () => {
    for (const to of ["+91 98765 43210", "＋９１ ９８７６５ ４３２１０", "0091 98765 43210", "09876543210", "9876543210"]) {
      const page = makePage(scriptPath, [], { initialRecipient: "+91 98765 43210", statusIcon: "msg-dblcheck", fastClock: true });
      const result = await page.send({ to, message: "Fixture only" });
      assert.equal(result.verified, true, `${to}: ${result.error}`);
      assert.equal(page.wasSent(), true, to);
    }
  });
  test(`${browser} verifies a saved name from Contact info without relying on navigation`, async () => {
    const numberRoute = makePage(scriptPath, [], {
      initialRecipient: "Anuj Singh",
      profilePhone: "+91 98765 43210",
      statusIcon: "msg-dblcheck",
      fastClock: true,
    });
    const check = await numberRoute.checkNumber("919876543210", true);
    assert.equal(check.matches, true);
    assert.equal(check.source, "Contact info");
    assert.equal(numberRoute.profileOpen(), false);
    assert.equal(numberRoute.draft(), "");
    assert.equal(numberRoute.wasSent(), false);
    const verified = await numberRoute.send({ to: "+91 98765 43210", message: "Fixture only" });
    assert.equal(verified.verified, true, verified.error);
    assert.equal(numberRoute.wasSent(), true);
    assert.equal(numberRoute.profileOpen(), false);

    for (const options of [
      {}, { initialRecipient: "+91 98765 43211" },
      { profilePhone: "+91 98765 43211\nAbout\n+91 98765 43210" },
      { profileName: "Different", profilePhone: "+91 98765 43210" },
      { group: true, initialRecipient: "+91 98765 43210" },
      { group: true, profilePhone: "+91 98765 43210" },
    ]) {
      const staleLink = makePage(scriptPath, [], {
        initialRecipient: "Anuj Singh", whatsappUrl: "https://web.whatsapp.com/send?phone=919876543210",
        fastClock: true, ...options,
      });
      const rejected = await staleLink.send({ to: "+91 98765 43210", message: "Fixture only" });
      assert.equal(rejected.verified, false);
      assert.equal(staleLink.wasSent(), false);
      assert.equal(staleLink.draft(), "");
    }
  });
  test(browser + " verifies multiple contact card layouts without trusting About text or partial matches", async () => {
    for (const [initialRecipient, number, block] of [
      ["Priya Rao", "919876543210", "PR\nPriya Rao\n+91 98765 43210"],
      ["Maya", "442079460123", "M\nMaya\n+44 20 7946 0123"],
      ["Nina", "12025550123", "Nina +1 (202) 555-0123"],
      ["José", "34912345678", "José\n+34\u202f912\u00a034\u00a056\u00a078"],
      ["अमन", "919876543211", "अमन\n+91 98765 43211"],
    ]) {
      const page = makePage(scriptPath, [], { initialRecipient, profilePhone: number, fastClock: true,
        cardText: "Contact info\n" + block + "\nAbout\n+1 202 555 0155" });
      assert.equal((await page.checkNumber(number)).matches, true, initialRecipient);
      assert.equal((await page.checkNumber("12025550155")).matches, false);
      assert.equal(page.wasSent(), false);
      const result = await page.send({ to: "+" + number, message: "Test fixture" });
      assert.equal(result.verified, true, result.error);
    }
    for (const block of ["Nina\nAbout\n+1 202 555 0123", "About\nNina\n+1 202 555 0123",
      "N\nDifferent\n+1 202 555 0123", "N\nNina\n+1 202 555 0155\nAbout\n+1 202 555 0123"]) {
      const page = makePage(scriptPath, [], { initialRecipient: "Nina", profilePhone: "other", fastClock: true,
        cardText: "Contact info\n" + block });
      assert.equal((await page.send({ to: "+12025550123", message: "Test fixture" })).verified, false);
      assert.equal(page.wasSent(), false);
      assert.equal(page.draft(), "");
    }
  });
  test(browser + " switches to a unique saved name and stops on duplicates, group titles and drafts", async () => {
    const page = makePage(scriptPath, ["Mary Jones 🌺"], { initialRecipient: "Previous", fastClock: true });
    assert.equal((await page.checkName("Mary Jones")).matches, false);
    assert.equal((await page.checkName("Mary Jones", true)).matches, true);
    assert.equal(page.wasSent(), false);
    assert.equal(page.draft(), "");
    assert.equal((await page.send({ to: "Mary Jones", message: "Test fixture" })).verified, true);
    for (const options of [
      { recentContactNames: ["Mary Jones", "Mary Jones 🌺"] },
      { group: true }, { initialDraft: "Unfinished" },
    ]) {
      const busy = makePage(scriptPath, ["Mary Jones"], { initialRecipient: "Mary Jones", fastClock: true, ...options });
      assert.equal((await busy.send({ to: "Mary Jones", message: "Test fixture" })).verified, false);
      assert.equal(busy.wasSent(), false);
      assert.equal(busy.draft(), options.initialDraft || "");
    }
  });
  test(browser + " routes 100 distinct simulated recipients by full number across saved and unsaved chats", async () => {
    // Reserved 555-01xx test numbers. makePage runs in an isolated VM with
    // no browser, WhatsApp connection or external send capability.
    for (let i = 0; i < 100; i++) {
      const tail = String(100 + i).padStart(4, "0");
      const number = "1202555" + tail;
      const formatted = "+1 (202) 555-" + tail;
      const saved = i % 2 === 0;
      const recipient = saved ? "Demo Customer " + i : formatted;
      const page = makePage(scriptPath, [recipient], {
        initialRecipient: "+44 20 7946 0123", directory: true, nestedDirectoryRows: true,
        recentContactNames: [], fastClock: true, profileName: recipient,
        profilePhone: saved ? formatted : undefined,
        accessibleRows: true, statusLabel: "10:12 Delivered",
      });
      const check = await page.checkNumber(number, true);
      assert.equal(check.matches, true, check.error);
      assert.equal(check.source, saved ? "Contact info" : "chat title");
      assert.equal(page.wasSent(), false);
      const message = "Fixture " + i + " — hello!";
      const result = await page.send({ to: "+" + number, number, message });
      assert.equal(result.verified, true, result.error);
      assert.equal((await page.receipts(message)).confirmed, 1);
    }
  });
  test(browser + " checks accessible WhatsApp receipts without disclosing any message text", async () => {
    const page = makePage(scriptPath, [], { initialRecipient: "Person", accessibleRows: true,
      statusLabel: "01:05 Delivered", secondStatus: "wds-ic-read", fastClock: true,
      initialOutgoingMessages: ["Other", "Private test", "Private test extra"] });
    const result = await page.receipts("Private test");
    assert.deepEqual([result.checked, result.matching, result.confirmed], [3, 1, 1]);
    assert.doesNotMatch(JSON.stringify(result), /Private|Other|Person/);
    assert.equal((await page.receipts("Priv")).matching, 0);
    assert.equal(page.wasSent(), false);
    assert.equal(page.draft(), "");
  });
  test(browser + " verifies only new, exact, confirmed outgoing rows in accessible layouts", async () => {
    for (const [statusLabel, secondStatus, verified] of [
      ["01:05 Delivered", "wds-ic-read", true], ["1:05 PM, Sent", "", true],
      ["", "wds-ic-sent", true], ["09:44 Read", "", true],
      ["01:05 Delivered", "msg-time", false], ["01:05 Failed", "wds-ic-read", false],
      ["01:05 Sending", "", false], ["Unrelated", "", false],
    ]) {
      const page = makePage(scriptPath, [], { initialRecipient: "+44 20 7946 0123", accessibleRows: true,
        statusLabel, secondStatus, initialOutgoingMessages: ["Same text"], fastClock: true });
      const result = await page.send({ to: "+442079460123", message: "Same text" });
      assert.equal(result.verified, verified, statusLabel);
      assert.equal(page.wasSent(), true);
    }
  });
  test(browser + " selects the saved result in place, verifies the number and protects drafts", async () => {
    const options = { initialRecipient: "+1 202 555 0100", directory: true, recentContactNames: [],
      nestedDirectoryRows: true, profileName: "Customer", profilePhone: "+1 202 555 0123", fastClock: true };
    const start = makePage(scriptPath, ["Customer"], options);
    const target = "12025550123";
    const check = await start.checkNumber(target, true);
    assert.equal(check.matches, true, check.error);
    assert.equal(check.source, "Contact info");
    assert.equal(start.wasSent(), false);
    assert.equal(start.draft(), "");
    const sent = await start.send({ to: "+" + target, number: target, message: "Fixture only" });
    assert.equal(sent.verified, true, sent.error);
    const busy = makePage(scriptPath, ["Customer"], { ...options, initialDraft: "Keep this" });
    assert.equal((await busy.checkNumber(target, true)).occupied, true);
    assert.equal(busy.draft(), "Keep this");
    const wrong = makePage(scriptPath, ["Customer"], { ...options, profilePhone: "+1 202 555 0140" });
    const mismatch = await wrong.checkNumber(target, true);
    assert.match(mismatch.error, /couldn't confirm/i);
    assert.equal(mismatch.canNavigate, undefined);
    assert.equal(wrong.wasSent(), false);
  });
  test(`${browser} detects a saved contact changing before Send and preserves a user-opened panel`, async () => {
    const page = makePage(scriptPath, [], {
      initialRecipient: "Saved contact", profilePhone: "+91 98765 43210", profileOpen: true, fastClock: true,
      beforeSend: ({ panel }) => { panel.innerText = "Contact info\nSaved contact\n+91 98765 43211"; },
    });
    const result = await page.send({ to: "+919876543210", message: "Fixture only" });
    assert.match(result.error, /changed/);
    assert.equal(page.wasSent(), false);
    assert.equal(page.profileOpen(), true);
  });
  test(`${browser} a disambiguating number takes precedence over the displayed name`, async () => {
    const params = { to: "Anuj", number: "911234567890", message: "Hello" };
    const wrong = makePage(scriptPath, [], { initialRecipient: "Anuj", fastClock: true });
    assert.equal((await wrong.send(params)).verified, false);
    assert.equal(wrong.wasSent(), false);
    const right = makePage(scriptPath, [], { initialRecipient: "+91 12345 67890", statusIcon: "msg-dblcheck" });
    assert.equal((await right.send(params)).verified, true);
  });
  test(`${browser} a concurrent request cannot change the chat during a send`, async () => {
    const page = makePage(scriptPath);
    const first = page.send({ to: "Anuj", message: "Hello" });
    const second = await page.send({ to: "Anuj", message: "Other message" });
    assert.equal(second.verified, false);
    assert.match(second.error, /another request/);
    assert.equal((await first).verified, true);
  });
  test(`${browser} WhatsApp companion resolves a multi-word contact without opening a chat`, async () => {
    const page = makePage(scriptPath, ["Anuj", "Anuj Singh"]);
    const result = await page.resolveContacts(["Anuj Singh Hey bro", "Anuj Singh Hey", "Anuj Singh", "Anuj"]);

    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      contact: "Anuj Singh",
      ambiguous: false,
      matches: ["Anuj Singh"],
    });
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
  });

  test(`${browser} WhatsApp companion searches the New chat directory beyond recent chats`, async () => {
    const page = makePage(scriptPath, ["Aabha Waghmare"], { directory: true, recentContactNames: [] });
    const result = await page.resolveContacts(["Aabha Waghmare hello", "Aabha Waghmare"]);

    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      contact: "Aabha Waghmare",
      ambiguous: false,
      matches: ["Aabha Waghmare"],
    });
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
  });

  test(`${browser} WhatsApp companion searches existing chats and restores the user's chat-list query`, async () => {
    const page = makePage(scriptPath, ["Girish Bhal"], {
      directory: true,
      recentContactNames: [],
      chatSearchNames: ["Girish Bhal"],
      chatSearchQuery: "Existing search",
    });
    const result = await page.resolveContacts(["Girish Bhal SIA contact lookup test", "Girish Bhal", "Girish"]);

    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      contact: "Girish Bhal",
      ambiguous: false,
      matches: ["Girish Bhal"],
    });
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
    assert.equal(page.chatSearchQuery(), "Existing search");
  });

  test(`${browser} WhatsApp companion treats nested accessible labels as one contact row`, async () => {
    const page = makePage(scriptPath, ["Aabha Waghmare"], { directory: true, nestedDirectoryRows: true, recentContactNames: [] });
    const result = await page.resolveContacts(["Aabha Waghmare hello", "Aabha Waghmare"]);

    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      contact: "Aabha Waghmare",
      ambiguous: false,
      matches: ["Aabha Waghmare"],
    });
    assert.equal(page.wasContactSelected(), false);
    assert.equal(page.wasSent(), false);
  });
}
