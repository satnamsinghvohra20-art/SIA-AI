const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scripts = [
  path.join(__dirname, "..", "browser-companion", "edge", "whatsapp-content.js"),
  path.join(__dirname, "..", "browser-companion", "firefox", "whatsapp-content.js"),
];

function makePage(scriptPath, contactNames = ["Anuj"], { directory = false, recentContactNames = contactNames, chatSearchNames = recentContactNames, chatSearchQuery = "", nestedDirectoryRows = false, renderOutgoing = (text) => text, initialOutgoingMessages = [] } = {}) {
  let onMessage;
  let searchOpen = false;
  let newChatOpen = false;
  let contactSelected = false;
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
      if (contactRows.includes(this) || directoryRows.some(({ button }) => button === this)) contactSelected = true;
      if (this === sendButton) {
        sent = true;
        outgoingMessages.push(new Element({ text: renderOutgoing(composer.innerText) }));
      }
    }
  }

  class HTMLInputElement extends Element {
    get value() { return this._value || ""; }
    set value(value) { this._value = value; }
  }
  class HTMLTextAreaElement extends HTMLInputElement {}
  outgoingMessages = initialOutgoingMessages.map((text) => new Element({ text: renderOutgoing(text) }));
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
  const header = new Element({ text: "Anuj" });
  const composer = new Element({ attributes: { "aria-label": "Message" } });
  const sidePane = {
    querySelectorAll: () => (searchField.value ? chatSearchRows : contactRows)
      .filter((row) => row.innerText.toLowerCase().includes(searchField.value.toLowerCase())),
  };
  const document = {
    activeElement: null,
    querySelectorAll(selector) {
      if (selector === 'input,textarea,[role="textbox"],[contenteditable="true"]') {
        return [searchField, ...(newChatOpen && directory ? [directorySearchField] : [])];
      }
      if (selector === '[contenteditable="true"]') return [composer];
      if (selector === 'button,[role="button"],[tabindex="0"],[data-testid]') return [searchButton, ...(directory ? [newChatButton] : []), sendButton];
      if (selector === 'button,[role="button"]') return [searchButton, ...(directory ? [newChatButton] : []), sendButton];
      if (selector === "#main .message-out") return outgoingMessages;
      return [];
    },
    querySelector(selector) {
      if (selector === "#pane-side") return sidePane;
      if (selector.includes("#main header") || selector.includes("conversation-info-header")) return contactSelected ? header : null;
      return null;
    },
    execCommand(command, _showUI, value) {
      if (command === "insertText" && this.activeElement) this.activeElement.innerText += value;
      return true;
    },
  };
  const api = { runtime: { onMessage: { addListener(callback) { onMessage = callback; } } } };
  const context = {
    browser: api,
    chrome: api,
    document,
    window: { PointerEvent: class {}, MouseEvent: class {}, KeyboardEvent: class {} },
    Element,
    HTMLInputElement,
    HTMLTextAreaElement,
    InputEvent: class {},
    Event: class {},
    PointerEvent: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
    setTimeout,
    clearTimeout,
    Date,
    URL,
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(scriptPath, "utf8"), context);

  return {
    send(params) {
      return new Promise((resolve) => onMessage({ type: "SIA_WA_SEND", params }, {}, resolve));
    },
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
