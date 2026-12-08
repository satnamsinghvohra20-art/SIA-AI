const connections = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const companionTabPatterns = [
  "https://sia-production-b745073e.up.railway.app/*",
  "https://web.whatsapp.com/*"
];

async function refreshCompanionTabs() {
  const tabs = await chrome.tabs.query({ url: companionTabPatterns });
  await Promise.all(tabs.filter((tab) => Number.isInteger(tab.id)).map((tab) => new Promise((resolve) => {
    chrome.tabs.reload(tab.id, {}, () => { void chrome.runtime.lastError; resolve(); });
  })));
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "update" || details.reason === "install") {
    setTimeout(() => { refreshCompanionTabs().catch(() => {}); }, 250);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "SIA_STATUS") {
    const active = [...connections.entries()].find((entry) => entry[1].readyState === WebSocket.OPEN);
    sendResponse({ connected: Boolean(active), sessionId: active ? active[0] : "" });
    return false;
  }
  if (message && message.type === "SIA_PAIR") {
    connect(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
});

function connect(data) {
  if (!data.origin || !data.sessionId || !data.pairToken) throw new Error("Incomplete SIA pairing data.");
  const old = connections.get(data.sessionId);
  if (old && old.readyState === WebSocket.OPEN) return Promise.resolve({ ok: true });
  const url = new URL("/ws/browser", data.origin.replace(/^http/, "ws"));
  url.searchParams.set("sessionId", data.sessionId);
  url.searchParams.set("pairToken", data.pairToken);
  const ws = new WebSocket(url.toString());
  connections.set(data.sessionId, ws);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("SIA browser connection timed out.")), 10000);
    ws.addEventListener("open", () => { clearTimeout(timeout); resolve({ ok: true }); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("SIA connection failed. Reload SIA.")); }, { once: true });
    ws.addEventListener("message", async (event) => {
      let command;
      try { command = JSON.parse(event.data); } catch (_) { return; }
      if (command.type === "ping") { ws.send(JSON.stringify({ type: "pong" })); return; }
      if (!command.id) return;
      try {
        const result = await sendViaWhatsApp(command.params || {});
        ws.send(JSON.stringify({ id: command.id, ok: true, result: result }));
      } catch (error) {
        ws.send(JSON.stringify({ id: command.id, ok: false, error: error.message }));
      }
    });
    ws.addEventListener("close", () => {
      if (connections.get(data.sessionId) === ws) connections.delete(data.sessionId);
      repair(data.sessionId);
    });
  });
}

async function repair(sessionId) {
  const tabs = await chrome.tabs.query({ url: [companionTabPatterns[0]] });
  const tab = tabs.find((item) => item.status === "complete") || tabs[0];
  if (tab && tab.id) chrome.tabs.sendMessage(tab.id, { type: "SIA_REPAIR" }).catch(() => {});
}

async function waitForReady(tabId) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: "SIA_WA_READY" });
      if (result && result.ready) return;
    } catch (_) {}
    await sleep(400);
  }
  throw new Error("WhatsApp Web did not finish loading. Check that you are signed in.");
}

async function sendViaWhatsApp(params) {
  const to = String(params.to || "").trim();
  const message = String(params.message || "");
  if (!to || !message) throw new Error("A WhatsApp contact and message are required.");
  const digits = to.replace(/\D/g, "");
  const number = digits.length >= 7 ? digits : null;
  const waTabs = await chrome.tabs.query({ url: ["https://web.whatsapp.com/*"] });
  const active = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  const allTabs = await chrome.tabs.query({});
  const isSiaTab = (tab) => String(tab.url || "").startsWith("https://sia-production-b745073e.up.railway.app/");
  const blankUrls = ["edge://newtab", "edge://newtab/", "chrome://newtab", "chrome://newtab/"];
  const blankTab = allTabs.find((tab) => blankUrls.includes(String(tab.url || "")));
  const target = waTabs.find((tab) => tab.active) || waTabs[0] ||
    blankTab || (active && !isSiaTab(active) ? active : allTabs.find((tab) => !isSiaTab(tab)));
  if (!target || !target.id) throw new Error("NO_WHATSAPP_TAB: no WhatsApp tab or other reusable tab is open. No new tab was opened.");
  const reuseWhatsApp = waTabs.length > 0;
  const originalUrl = target.url;
  const originalActiveId = active && active.id;
  const destination = number ? "https://web.whatsapp.com/send?phone=" + number : "https://web.whatsapp.com/";
  try {
    if (!reuseWhatsApp || (number && !String(target.url).includes("phone=" + number))) {
      await updateTabAndWait(target.id, { url: destination, active: true });
    } else {
      await chrome.tabs.update(target.id, { active: true });
    }
    await waitForReady(target.id);
    const result = await chrome.tabs.sendMessage(target.id, {
      type: "SIA_WA_SEND", params: { to: to, message: message, number: number }
    });
    if (!result || !result.sent || !result.verified) throw new Error((result && result.error) || "WhatsApp could not verify the message as sent.");
    return { sent: true, verified: true, reusedTab: true, whatsappTabWasOpen: reuseWhatsApp, recipient: to };
  } finally {
    if (!reuseWhatsApp && originalUrl) await chrome.tabs.update(target.id, { url: originalUrl }).catch(() => {});
    if (reuseWhatsApp && originalActiveId && originalActiveId !== target.id) await chrome.tabs.update(originalActiveId, { active: true }).catch(() => {});
  }
}

function updateTabAndWait(tabId, update) {
  return new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("WhatsApp tab navigation timed out."));
    }, 30000);
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    try { await chrome.tabs.update(tabId, update); }
    catch (error) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      reject(error);
    }
  });
}


