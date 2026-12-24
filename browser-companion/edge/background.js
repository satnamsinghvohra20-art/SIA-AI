const api = globalThis.browser || globalThis.chrome;
const connections = new Map();
let whatsappBusy = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const companionTabPatterns = [
  "https://sia-production-b745073e.up.railway.app/*",
  "https://sia-ai-b56c.onrender.com/*",
  "https://web.whatsapp.com/*"
];

async function attachCompanionTabs() {
  const tabs = await api.tabs.query({ url: companionTabPatterns });
  // An updated extension loses the old content-script connection. Reattach
  // in the existing document so drafts, scroll position and calls survive.
  await Promise.allSettled(tabs.map(async tab => {
    if (!Number.isInteger(tab.id) || tab.discarded || tab.status !== "complete") return;
    const origin = new URL(tab.url).origin;
    if (!companionTabPatterns.includes(origin + "/*")) return;
    const file = origin === "https://web.whatsapp.com" ? "whatsapp-content.js" : "sia-content.js";
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: [file] });
  }));
}

api.runtime.onInstalled.addListener((details) => {
  if (details.reason === "update" || details.reason === "install") {
    return attachCompanionTabs().catch(() => {});
  }
});

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "SIA_STATUS") {
    const active = [...connections.entries()].find((entry) => entry[1].readyState === WebSocket.OPEN);
    sendResponse({ connected: Boolean(active), sessionId: active ? active[0] : "" });
    return false;
  }
  if (message && message.type === "SIA_SESSION_CONNECTION_STATUS") {
    const connection = connections.get(message.sessionId);
    sendResponse({ connected: connection?.readyState === WebSocket.OPEN, sessionId: message.sessionId || "" });
    return false;
  }
  if (message && message.type === "SIA_RECONNECT") {
    reconnectCompanion().then(sendResponse).catch((error) => sendResponse({ connected: false, error: error.message }));
    return true;
  }
  if (message && message.type === "SIA_PAIR") {
    connect(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
});

async function reconnectCompanion() {
  const patterns = companionTabPatterns.slice(0, 2);
  const [tabs, activeTabs] = await Promise.all([
    api.tabs.query({ url: patterns }),
    api.tabs.query({ url: patterns, active: true, lastFocusedWindow: true }),
  ]);
  const tab = activeTabs.find((item) => Number.isInteger(item.id))
    || tabs.find((item) => item.status === "complete" && Number.isInteger(item.id))
    || tabs.find((item) => Number.isInteger(item.id));
  if (!tab) throw new Error("Open SIA in this browser and sign in before reconnecting.");

  let pairing;
  try {
    pairing = await api.tabs.sendMessage(tab.id, { type: "SIA_REPAIR" });
  } catch (_) {
    try {
      await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["sia-content.js"] });
      pairing = await api.tabs.sendMessage(tab.id, { type: "SIA_REPAIR" });
    } catch {
      throw new Error("The SIA page script is unavailable. Check site access and reconnect in the existing SIA tab.");
    }
  }
  if (!pairing?.ok || !pairing.sessionId) {
    throw new Error(pairing?.error || "The SIA page could not start pairing. Refresh the existing SIA tab and retry.");
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const connection = connections.get(pairing.sessionId);
    if (connection?.readyState === WebSocket.OPEN) return { connected: true, sessionId: pairing.sessionId };
    await sleep(250);
  }
  throw new Error("SIA did not reconnect. Sign in and refresh the existing SIA tab, then try again.");
}

function sendSocketMessage(ws, message) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(message));
    return true;
  } catch (_) {
    return false;
  }
}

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
      if (command.type === "ping") { sendSocketMessage(ws, { type: "pong" }); return; }
      if (!command.id) return;
      try {
        let result;
        if (command.type === "SIA_OPEN_URL") {
          result = await openOrReuseSiteTab(command.params || {});
        } else if (command.type === "send_whatsapp" || command.type === "resolve_whatsapp_contact") {
          // Guard tab discovery too, before the page script can reject a second action.
          if (whatsappBusy) throw new Error("WhatsApp is handling another request. Wait for its result before retrying.");
          whatsappBusy = true;
          try {
            const action = command.type === "send_whatsapp" ? sendViaWhatsApp : resolveWhatsAppContact;
            result = await action(command.params || {});
          } finally {
            whatsappBusy = false;
          }
        } else if (command.type === "SIA_DEVICE_ACTION") {
          result = await runPageAction(command.params || {});
        } else {
          throw new Error("Unsupported SIA browser command.");
        }
        sendSocketMessage(ws, { id: command.id, ok: true, result: result });
      } catch (error) {
        sendSocketMessage(ws, { id: command.id, ok: false, error: error.message });
      }
    });
    ws.addEventListener("close", () => {
      if (connections.get(data.sessionId) === ws) connections.delete(data.sessionId);
      repair(data.sessionId);
    });
  });
}

async function runPageAction({ action, params = {} }) {
  const allowed = new Set(["ui_read_screen", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "add_to_cart", "submit_order"]);
  if (!allowed.has(action)) throw new Error("This browser action is not supported by SIA Companion.");
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !Number.isInteger(tab.id)) throw new Error("No active browser tab is available for SIA.");
  let page;
  try { page = new URL(String(tab.url || "")); }
  catch (_) { throw new Error("SIA can only inspect a regular http or https page."); }
  if (!["http:", "https:"].includes(page.protocol)) {
    throw new Error("SIA can only inspect a regular http or https page.");
  }
  const originPattern = `${page.origin}/*`;
  const allowedForSite = await api.permissions.contains({ origins: [originPattern] });
  if (!allowedForSite) {
    throw new Error(`SIA does not have access to ${page.hostname} yet. Open the SIA Companion popup on this page and choose “Allow this site for SIA”. The permission is limited to this site.`);
  }
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["page-actions.js"] });
  const response = await api.tabs.sendMessage(tab.id, { type: "SIA_PAGE_ACTION", action, params });
  if (!response?.ok) throw new Error(response?.error || "The browser page action did not complete.");
  const { ok, ...result } = response;
  return result;
}

async function repair(sessionId) {
  const tabs = await api.tabs.query({ url: companionTabPatterns.slice(0, 2) });
  const candidates = await Promise.all(tabs.filter((item) => Number.isInteger(item.id)).map(async (tab) => {
    try {
      const state = await api.tabs.sendMessage(tab.id, { type: "SIA_SESSION_STATUS" });
      return { tab, sessionId: state?.sessionId || "" };
    } catch (_) {
      return { tab, sessionId: "" };
    }
  }));
  const match = candidates.find((candidate) => candidate.sessionId === sessionId);
  const fallback = candidates.find((candidate) => candidate.tab.status === "complete") || candidates[0];
  const target = match || fallback;
  if (target?.tab?.id) api.tabs.sendMessage(target.tab.id, { type: "SIA_REPAIR" }).catch(() => {});
}

async function waitForReady(tabId, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  let injected = false;
  let refreshedStaleScript = false;
  const expectedVersion = api.runtime.getManifest?.().version || "";
  while (Date.now() < end) {
    let tab;
    try { tab = await api.tabs.get(tabId); } catch (_) {}
    if (tab?.discarded) {
      await api.tabs.update(tabId, { active: true }).catch(() => {});
      await sleep(150);
      continue;
    }
    if (tab && tab.status !== "complete") {
      await sleep(150);
      continue;
    }
    let result;
    try { result = await api.tabs.sendMessage(tabId, { type: "SIA_WA_READY" }); } catch (_) {}
    if (result && result.ready && (!expectedVersion || result.version === expectedVersion)) return;
    if (result?.ready && !refreshedStaleScript) {
      // The extension can update while an older WhatsApp page helper remains
      // alive. Reload only the existing tab, and only after a direct DOM
      // check confirms that the message composer contains no draft.
      let draftCheck;
      try {
        const state = await api.scripting.executeScript({
          target: { tabId },
          func: () => {
            const footer = document.querySelector("#main footer");
            const fields = footer ? [...footer.querySelectorAll('[contenteditable="true"], textarea, input')] : [];
            return fields.some(field => String(field.innerText || field.value || "").trim());
          },
        });
        draftCheck = state?.[0]?.result;
      } catch (_) {}
      if (draftCheck !== false) {
        throw new Error("WhatsApp is using an older SIA helper, and I could not confirm its message composer is empty. I left the tab untouched; save any draft before refreshing it.");
      }
      refreshedStaleScript = true;
      injected = false;
      await api.tabs.reload(tabId);
      await sleep(150);
      continue;
    }
    if (result) {
      await sleep(150);
      continue;
    }
    if (!injected) {
      try {
        await api.scripting.executeScript({ target: { tabId }, files: ["whatsapp-content.js"] });
        injected = true;
      } catch (error) {
        throw new Error("SIA Companion could not attach to WhatsApp Web. " + (error?.message || "Check the extension's WhatsApp site access."));
      }
    }
    await sleep(150);
  }
  throw new Error("SIA Companion could not reach WhatsApp Web's page script. Keep WhatsApp Web signed in, then refresh that existing tab and retry.");
}

function siteKey(hostname) {
  const rawHost = String(hostname || "").toLowerCase();
  const host = rawHost.startsWith("www.") ? rawHost.slice(4) : rawHost;
  if (host === "youtu.be" || host.endsWith(".youtube.com") || host === "youtube.com") return "youtube.com";
  if (host === "web.whatsapp.com" || host.endsWith(".whatsapp.com") || host === "whatsapp.com") return "whatsapp.com";
  if (host === "google.com") return "google.com";
  return host;
}

async function waitForBrowserTab(tabId, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const tab = await api.tabs.get(tabId);
      if (tab.status === "complete") return tab;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error("The requested website did not finish loading.");
}

async function openOrReuseSiteTab(params) {
  const requestedUrl = String(params.url || "").trim();
  if (!requestedUrl) throw new Error("A website URL is required.");
  let destination;
  try { destination = new URL(requestedUrl); }
  catch (_) { throw new Error("SIA received an invalid website URL."); }
  if (!["http:", "https:"].includes(destination.protocol)) {
    throw new Error("SIA can only open http or https websites in a browser tab.");
  }

  const requestedSite = siteKey(destination.hostname);
  const tabs = await api.tabs.query({});
  const matches = tabs.filter((tab) => {
    try {
      const candidate = new URL(String(tab.url || ""));
      return ["http:", "https:"].includes(candidate.protocol) && siteKey(candidate.hostname) === requestedSite;
    } catch (_) {
      return false;
    }
  });
  // Prefer the page that already contains the requested destination. A
  // sleeping tab should not displace a matching, already loaded page.
  const openWhatsApp = destination.href === "https://web.whatsapp.com/";
  const samePage = matches.filter(tab => {
    const current = new URL(tab.url);
    return openWhatsApp ? current.origin === destination.origin : current.href === destination.href;
  });
  const existing = preferLoadedTab(samePage) || preferLoadedTab(matches);
  if (existing && Number.isInteger(existing.id)) {
    const navigate = openWhatsApp
      ? new URL(existing.url).origin !== destination.origin
      : !params.reuseOnly && new URL(existing.url).href !== destination.href;
    if (navigate) {
      await updateTabAndWait(existing.id, { url: destination.href, active: true });
    } else if (!existing.active) {
      await api.tabs.update(existing.id, { active: true });
    }
    return { opened: true, reusedTab: true, url: navigate ? destination.href : existing.url, tabId: existing.id };
  }

  const created = await api.tabs.create({ url: destination.href, active: true });
  if (!Number.isInteger(created.id)) throw new Error("The browser did not create the requested tab.");
  await waitForBrowserTab(created.id);
  return { opened: true, reusedTab: false, url: destination.href, tabId: created.id };
}

function preferLoadedTab(tabs) {
  return tabs.find(tab => tab.active && !tab.discarded) ||
    tabs.find(tab => !tab.discarded && tab.status === "complete") ||
    tabs.find(tab => !tab.discarded) || tabs[0];
}

async function restorePreviousTab(previousId, targetId) {
  if (!previousId || previousId === targetId) return;
  // A person may have switched tabs while waiting for a receipt.
  const current = await api.tabs.get(targetId).catch(() => null);
  if (current?.active) await api.tabs.update(previousId, { active: true }).catch(() => {});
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

async function sendViaWhatsApp(params) {
  const to = String(params.to || "").trim();
  const message = String(params.message || "");
  if (!to || !message) throw new Error("A WhatsApp contact and message are required.");
  const numberInput = String(params.number || to).trim();
  const number = normalizeWhatsAppNumber(numberInput);
  if ((params.number && !number) || (isPhoneLike(numberInput) && !number)) {
    throw new Error("Use the full WhatsApp number with its country code (7 to 15 digits). No message was sent.");
  }
  const waTabs = await api.tabs.query({ url: ["https://web.whatsapp.com/*"] });
  const active = (await api.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  const reuseWhatsApp = waTabs.length > 0;
  const originalActiveId = active && active.id;
  const destination = number ? "https://web.whatsapp.com/send?phone=" + number : "https://web.whatsapp.com/";
  let target = preferLoadedTab(waTabs);
  if (!target) {
    target = await api.tabs.create({ url: destination, active: true });
    if (!target || !Number.isInteger(target.id)) throw new Error("Could not open a WhatsApp tab.");
  }
  try {
    if (reuseWhatsApp && !target.active) {
      await api.tabs.update(target.id, { active: true });
    }
    await waitForReady(target.id);
    let selectInPage = false;
    if (reuseWhatsApp && number) {
      const current = await api.tabs.sendMessage(target.id, { type: "SIA_WA_CHECK_NUMBER", number });
      if (current?.occupied) throw new Error("WhatsApp is busy or has a draft. I left it untouched.");
      if (typeof current?.matches !== "boolean") throw new Error("The current WhatsApp chat could not be verified. No message was sent.");
      if (!current.matches && number) {
        // Search can find saved contacts, but WhatsApp's directory does not
        // reliably return unsaved numbers. The exact number also takes
        // precedence when a contact name is supplied for disambiguation.
        // Reuse this WhatsApp tab for its direct-chat route instead of
        // falling back to a contact-name search or creating another tab.
        await updateTabAndWait(target.id, { url: destination, active: true });
        await waitForReady(target.id);
      } else {
        selectInPage = !current.matches;
      }
    }
    const result = await api.tabs.sendMessage(target.id, {
      type: "SIA_WA_SEND", params: { to, message, number, selectInPage }
    });
    if (!result || !result.sent || !result.verified) throw new Error((result && result.error) || "WhatsApp could not verify the message as sent.");
    return { sent: true, verified: true, reusedTab: reuseWhatsApp, createdNewTab: !reuseWhatsApp, whatsappTabWasOpen: reuseWhatsApp, recipient: to };
  } finally {
    if (reuseWhatsApp) await restorePreviousTab(originalActiveId, target.id);
  }
}

async function resolveWhatsAppContact(params) {
  const [activeTab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  const tabs = await api.tabs.query({ url: ["https://web.whatsapp.com/*"] });
  const target = preferLoadedTab(tabs)
    || await api.tabs.create({ url: "https://web.whatsapp.com/", active: true });
  if (!Number.isInteger(target?.id)) throw new Error("Could not open a WhatsApp tab.");
  try {
    // WhatsApp Web throttles and sometimes suspends background tabs. Bring
    // its tab forward for the read-only lookup, then restore SIA.
    if (!target.active) await api.tabs.update(target.id, { active: true });
    await waitForReady(target.id, 8000);
    const result = await api.tabs.sendMessage(target.id, {
      type: "SIA_WA_RESOLVE_CONTACT",
      candidates: Array.isArray(params.candidates) ? params.candidates.slice(0, 8) : [],
    });
    if (!result || result.error) throw new Error(result?.error || "WhatsApp contact search did not respond.");
    return { ...result, available: true };
  } finally {
    await restorePreviousTab(activeTab?.id, target.id);
  }
}

function updateTabAndWait(tabId, update) {
  return new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => {
      api.tabs.onUpdated.removeListener(listener);
      reject(new Error("WhatsApp tab navigation timed out."));
    }, 30000);
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timer);
        api.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    api.tabs.onUpdated.addListener(listener);
    try { await api.tabs.update(tabId, update); }
    catch (error) {
      clearTimeout(timer);
      api.tabs.onUpdated.removeListener(listener);
      reject(error);
    }
  });
}

