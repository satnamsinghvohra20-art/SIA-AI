const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scripts = [
  path.join(__dirname, "..", "browser-companion", "edge", "whatsapp-content.js"),
  path.join(__dirname, "..", "browser-companion", "firefox", "whatsapp-content.js"),
];

function makePage(scriptPath, contactNames = ["Anuj"]) {
  let onMessage;
  let searchOpen = false;
  let contactSelected = false;
  let sent = false;

  class Element {
    constructor({ attributes = {}, text = "", children = [] } = {}) {
      this.attributes = attributes;
      this.innerText = text;
      this.children = children;
      this.offsetWidth = 140;
      this.offsetHeight = 32;
      this.isContentEditable = false;
    }
    getAttribute(name) { return this.attributes[name] || ""; }
    querySelectorAll(selector) {
      if (selector.includes("aria-label") || selector.includes("data-icon") || selector.includes("data-testid") || selector.includes("[title]")) {
        return this.children;
      }
      if (selector.includes("cell-frame-container")) return [];
      return [];
    }
    matches(selector) { return selector.includes("cell-frame-container") && this.getAttribute("data-testid") === "cell-frame-container"; }
    closest() { return null; }
    scrollIntoView() {}
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 10, top: 10, width: 140, height: 32 }; }
    dispatchEvent() { return true; }
    click() {
      if (this === searchButton) searchOpen = true;
      if (contactRows.includes(this)) contactSelected = true;
      if (this === sendButton) {
        sent = true;
        outgoingMessage.innerText = composer.innerText;
      }
    }
  }

  class HTMLInputElement extends Element {
    get value() { return this._value || ""; }
    set value(value) { this._value = value; }
  }
  class HTMLTextAreaElement extends HTMLInputElement {}
  const searchIcon = new Element({ attributes: { "data-icon": "search" } });
  const searchButton = new Element({ children: [searchIcon] });
  const sendButton = new Element({ attributes: { "aria-label": "Send" } });
  const searchField = new HTMLInputElement({ attributes: { "data-testid": "chat-list-search" } });
  const contactRows = contactNames.map((name) => new Element({ attributes: { "data-testid": "cell-frame-container" }, text: name }));
  const header = new Element({ text: "Anuj" });
  const composer = new Element({ attributes: { "aria-label": "Message" } });
  const outgoingMessage = new Element();
  const sidePane = {
    querySelectorAll: () => contactRows.filter((row) => row.innerText.toLowerCase().includes(searchField.value.toLowerCase())),
  };
  const document = {
    activeElement: null,
    querySelectorAll(selector) {
      if (selector === 'input,textarea,[role="textbox"],[contenteditable="true"]') return searchOpen ? [searchField] : [];
      if (selector === '[contenteditable="true"]') return [composer];
      if (selector === 'button,[role="button"],[tabindex="0"],[data-testid]') return [searchButton, sendButton];
      if (selector === 'button,[role="button"]') return [searchButton, sendButton];
      if (selector === "#main .message-out") return sent ? [outgoingMessage] : [];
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
}
