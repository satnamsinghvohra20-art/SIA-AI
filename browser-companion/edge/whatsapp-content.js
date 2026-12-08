const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function isVisible(el) { return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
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
async function chooseContact(name) {
  const exact = (value) => String(value || "").trim().toLocaleLowerCase() === name.toLocaleLowerCase();
  let found = [...document.querySelectorAll('[title], [aria-label], [role="listitem"], [role="row"]')]
    .filter(isVisible).find((el) => exact(el.getAttribute("title") || el.getAttribute("aria-label") || el.innerText));
  if (found) {
    (found.closest('[role="listitem"], [role="row"], [data-testid="cell-frame-container"]') || found).click();
    return;
  }
  let field = [...document.querySelectorAll('[contenteditable="true"],input')].filter(isVisible)
    .find((el) => /search/i.test(el.getAttribute("aria-label") || el.getAttribute("placeholder") || ""));
  if (!field) {
    const button = [...document.querySelectorAll('button,[role="button"]')].find((el) => /search/i.test(el.getAttribute("aria-label") || el.title || ""));
    if (button) button.click();
    await sleep(250);
    field = [...document.querySelectorAll('[contenteditable="true"],input')].filter(isVisible)
      .find((el) => /search/i.test(el.getAttribute("aria-label") || el.getAttribute("placeholder") || ""));
  }
  if (!field) throw new Error("Could not find WhatsApp contact search.");
  if (field.isContentEditable) fill(field, name);
  else { field.value = name; field.dispatchEvent(new InputEvent("input", { bubbles: true, data: name })); }
  found = await waitFor(() => [...document.querySelectorAll('[title], [aria-label], [role="listitem"], [role="row"]')]
    .filter(isVisible).find((el) => exact(el.getAttribute("title") || el.getAttribute("aria-label") || el.innerText)));
  if (!found) throw new Error("WhatsApp contact " + name + " was not found; no message was sent.");
  (found.closest('[role="listitem"], [role="row"], [data-testid="cell-frame-container"]') || found).click();
}
async function send(params) {
  if (!String(params.message || "").trim()) throw new Error("Message cannot be empty.");
  if (!params.number) { await chooseContact(String(params.to || "").trim()); await sleep(400); }
  const field = await waitFor(composer);
  if (!field) throw new Error("Could not find WhatsApp's message field.");
  if (field.innerText.trim()) throw new Error("The WhatsApp message field contains an existing draft. It was left untouched.");
  fill(field, params.message);
  if (field.innerText !== params.message) throw new Error("WhatsApp did not accept the complete message.");
  const sendButton = await waitFor(() => [...document.querySelectorAll('button,[role="button"]')].filter(isVisible)
    .find((el) => /^(send)$/i.test(el.getAttribute("aria-label") || el.title || "")));
  if (!sendButton) throw new Error("WhatsApp Send button is unavailable; the message was not sent.");
  sendButton.click();
  const verified = await waitFor(() => [...document.querySelectorAll(".message-out,[data-testid='msg-container']")]
    .filter(isVisible).some((el) => el.innerText.includes(params.message)), 12000);
  if (!verified) throw new Error("WhatsApp did not verify the sent message. Check the chat before retrying.");
  return { sent: true, verified: true };
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message && message.type === "SIA_WA_READY") {
    respond({ ready: document.readyState !== "loading" && !!document.querySelector("#app") });
    return false;
  }
  if (message && message.type === "SIA_WA_SEND") {
    send(message.params).then(respond).catch((error) => respond({ sent: false, verified: false, error: error.message }));
    return true;
  }
});

