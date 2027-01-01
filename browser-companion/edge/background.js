const api = globalThis.browser || globalThis.chrome;
const connections = new Map();
const connecting = new Map();
let whatsappBusy = false;
let videoBusy = false;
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
  const awake = item => Number.isInteger(item.id) && !item.discarded && !item.frozen;
  const tab = activeTabs.find(awake)
    || tabs.find(item => awake(item) && item.status === "complete")
    || tabs.find(awake);
  if (!tab) throw new Error(tabs.length
    ? "Switch to your existing SIA tab to wake it up. Reconnection is automatic."
    : "Open SIA in this browser and sign in before reconnecting.");

  let pairing;
  try {
    pairing = await api.tabs.sendMessage(tab.id, { type: "SIA_REPAIR" });
  } catch (_) {
    try {
      await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["sia-content.js"] });
      pairing = await api.tabs.sendMessage(tab.id, { type: "SIA_REPAIR" });
    } catch {
      throw new Error("Switch to the existing SIA tab and wait for it to load. If it stays disconnected, check the extension’s access to SIA.");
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

async function connect(data) {
  if (!data.origin || !data.sessionId || !data.pairToken) throw new Error("Incomplete SIA pairing data.");
  if (!companionTabPatterns.slice(0, 2).includes(data.origin + "/*")) throw new Error("Unrecognized SIA site.");
  // Tabs sharing a session may all wake at once. One handshake owns the
  // session until it opens or fails. Never replace an opening socket.
  const pending = connecting.get(data.sessionId);
  if (pending) return pending;
  const old = connections.get(data.sessionId);
  if (old && old.readyState === WebSocket.OPEN) return { ok: true };
  const attempt = openConnection(data);
  connecting.set(data.sessionId, attempt);
  try { return await attempt; }
  finally { connecting.delete(data.sessionId); }
}

function openConnection(data) {
  const url = new URL("/ws/browser", data.origin.replace(/^http/, "ws"));
  url.searchParams.set("sessionId", data.sessionId);
  url.searchParams.set("pairToken", data.pairToken);
  const ws = new WebSocket(url.toString());
  connections.set(data.sessionId, ws);
  return new Promise((resolve, reject) => {
    let opened = false;
    // Keep the actual post-redirect URL local to this connection.
    let lastNavigation = null;
    const current = () => connections.get(data.sessionId) === ws;
    const fail = (message) => {
      if (opened || !current()) return;
      clearTimeout(timeout);
      connections.delete(data.sessionId);
      reject(new Error(message));
      ws.close();
    };
    const timeout = setTimeout(() => fail("SIA browser connection timed out."), 10000);
    ws.addEventListener("open", () => {
      if (!current()) return ws.close();
      clearTimeout(timeout);
      opened = true;
      resolve({ ok: true });
    }, { once: true });
    ws.addEventListener("error", () => fail("SIA connection failed. Retrying automatically."), { once: true });
    ws.addEventListener("message", async (event) => {
      if (!opened || !current() || ws.readyState !== WebSocket.OPEN) return;
      let command;
      try { command = JSON.parse(event.data); } catch (_) { return; }
      if (command.type === "ping") { sendSocketMessage(ws, { type: "pong" }); return; }
      if (!command.id) return;
      try {
        let result;
        if (command.type === "SIA_OPEN_URL") {
          if (command.params?.playVideo === true) {
            if (videoBusy) throw new Error("A video request is still running. Check the YouTube tab.");
            videoBusy = true;
            try { result = await playYouTubeResult(command.params.url); }
            finally { videoBusy = false; }
          } else {
            const { currentUrl, ...receipt } = await openOrReuseSiteTab(command.params || {});
            lastNavigation = { id: command.id, tabId: receipt.tabId, url: currentUrl };
            result = { ...receipt, navigationId: command.id };
          }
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
          result = await runPageAction(command.params || {}, lastNavigation);
        } else {
          throw new Error("Unsupported SIA browser command.");
        }
        sendSocketMessage(ws, { id: command.id, ok: true, result: result });
      } catch (error) {
        sendSocketMessage(ws, { id: command.id, ok: false, error: error.message });
      }
    });
    ws.addEventListener("close", () => {
      if (!current()) return;
      if (!opened) return fail("SIA closed the connection before pairing. Retrying automatically.");
      connections.delete(data.sessionId);
      repair(data.sessionId).catch(() => {}); // Page heartbeat also checks for disconnections.
    });
  });
}

async function runPageAction({ action, params = {}, navigationId }, lastNavigation) {
  const allowed = new Set(["ui_read_screen", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "add_to_cart", "submit_order"]);
  if (!allowed.has(action)) throw new Error("This browser action is not supported by SIA Companion.");
  let [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !Number.isInteger(tab.id)) throw new Error("No active browser tab is available for SIA.");
  const samePage = () => navigationId === lastNavigation?.id && tab?.id === lastNavigation.tabId &&
    tab.url === lastNavigation.url && committedPage(tab);
  if (navigationId && !samePage()) {
    throw new Error("The active page changed during this task. I stopped before using a different page.");
  }
  if (navigationId && tab.status !== "complete") {
    await waitForBrowserTab(tab.id, {
      expectedUrl: tab.url, allowTitle: action === "ui_read_screen" && params.titleOnly === true,
    });
    [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
    if (!samePage()) throw new Error("The active page changed during this task. I stopped before using a different page.");
  }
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
  await api.scripting.executeScript({
    target: { tabId: tab.id }, files: ["page-actions.js"],
    ...(navigationId && action === "ui_read_screen" && params.titleOnly ? { injectImmediately: true } : {}),
  });
  const response = await api.tabs.sendMessage(tab.id, {
    type: "SIA_PAGE_ACTION", action, params, ...(navigationId ? { expectedUrl: tab.url } : {}),
  });
  if (!response?.ok) throw new Error(response?.error || "The browser page action did not complete.");
  const { ok, ...result } = response;
  return result;
}

async function repair(sessionId) {
  const tabs = await api.tabs.query({ url: companionTabPatterns.slice(0, 2) });
  const candidates = await Promise.all(tabs.filter(item => Number.isInteger(item.id) && !item.discarded && !item.frozen).map(async (tab) => {
    try {
      const state = await api.tabs.sendMessage(tab.id, { type: "SIA_SESSION_STATUS" });
      return { tab, sessionId: state?.sessionId || "" };
    } catch (_) {
      return { tab, sessionId: "" };
    }
  }));
  const match = candidates.find((candidate) => candidate.sessionId === sessionId);
  const target = match || candidates.find(candidate => !candidate.sessionId && candidate.tab.status === "complete");
  if (target && !connections.has(sessionId)) await api.tabs.sendMessage(target.tab.id, { type: "SIA_REPAIR" });
}

async function waitForReady(tabId, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  let injected = false;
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
    if (result?.ready && injected) {
      throw new Error("WhatsApp is still using an older SIA helper. I left the tab untouched. Save any draft and refresh WhatsApp once.");
    }
    if (result && !result.ready) {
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

function committedPage(tab) {
  return /^https?:\/\//i.test(tab.url || "") && !tab.discarded && !tab.frozen && !tab.pendingUrl;
}

// Check only permitted pages. Return readiness or a failure code, never
// the title or page content. A readable title can precede the load event.
async function checkPageLoad(tab) {
  let frame;
  try {
    if (!await api.permissions.contains({ origins: [new URL(tab.url).origin + "/*"] })) return null;
    [frame] = await api.scripting.executeScript({
      target: { tabId: tab.id }, injectImmediately: true, args: [tab.url],
      func: expected => {
        if (location.href !== expected) return "changed";
        const status = globalThis.performance?.getEntriesByType?.("navigation")?.[0]?.responseStatus;
        if (status >= 400 && status <= 599) return status;
        if (!status && /^403 forbidden$/i.test(document.title.trim())) return 403;
        if (/^client challenge$/i.test(document.title.trim())) return "challenge";
        // A streamed document can display its title and body long before
        // parsing ends. Only navigation and title reads use this shortcut.
        if (document.hidden || !document.title.trim()) return false;
        if (document.readyState !== "loading") return true;
        return status >= 200 && status < 300 && document.body ? "streaming" : false;
      },
    });
  } catch (error) {
    if (/showing (?:an? )?error page/i.test(error?.message || "")) {
      throw new Error("The browser could not load the website. Check the address and connection.");
    }
    // Restricted tabs can still open normally, but cannot use early readiness.
    return null;
  }
  const result = frame?.result;
  if (typeof result === "number" && result >= 400 && result <= 599) {
    throw new Error(`The website returned HTTP ${result}. I stopped before using the error page.`);
  }
  if (result === "changed" || result === "challenge" || result === "streaming") return result;
  return typeof result === "boolean" ? result : null;
}

// YouTube converts spaces from %20 to +. Keep literal %2B, filters,
// parameter order and fragments distinct when comparing searches.
function youtubeSearchKey(url) {
  if (!url.startsWith("https://www.youtube.com/results?")) return null;
  const page = new URL(url);
  if (!page.searchParams.has("search_query")) return null;
  page.search = page.search.replaceAll("%20", "+");
  return page.href;
}

async function waitForBrowserTab(tabId, { expectedUrl, previousUrl, searchKey, allowTitle = false } = {}) {
  const end = Date.now() + 30000;
  let verificationDeadline;
  let streamingUrl;
  let nextProbe = expectedUrl ? 0 : Date.now() + 750;
  while (Date.now() < end) {
    const tab = await api.tabs.get(tabId);
    if (!tab.active) throw new Error("The active tab changed while the website was loading.");
    if (expectedUrl && (tab.url !== expectedUrl || !committedPage(tab))) {
      throw new Error("The active page changed while the website was loading.");
    }
    // tabs.update can resolve while the old page still reports "complete".
    if (committedPage(tab) && tab.url !== previousUrl) {
      if (!searchKey && streamingUrl && tab.url !== streamingUrl &&
          (streamingUrl.includes("#") || tab.url.split("#")[0] !== streamingUrl)) {
        throw new Error("The active page changed while the website was loading.");
      }
      if (searchKey) {
        const current = youtubeSearchKey(tab.url);
        // Use the normal page deadline even on slow theme refreshes.
        // Never act on the temporary page or renavigate the tab.
        if (current === searchKey + "&themeRefresh=1") {
          await sleep(100);
          continue;
        }
        if (current !== searchKey) throw new Error("The active page changed while the website was loading.");
      }
      const complete = tab.status === "complete";
      if (complete && (!allowTitle || expectedUrl)) return tab;
      if (allowTitle && (complete || (tab.status === "loading" && Date.now() >= nextProbe))) {
        const result = await checkPageLoad(tab);
        if (result === "changed") {
          // Only during the initial search, get a fresh tab snapshot and
          // recheck the whole query before probing the new address.
          if (!searchKey) throw new Error("The active page changed while the website was loading.");
          await sleep(100);
          continue;
        }
        // Let a temporary verification page settle on its own. Never click
        // it, reload it or run linked actions on the challenge.
        if (result === "challenge" || (verificationDeadline && result === null)) {
          verificationDeadline ??= Date.now() + 4000;
          if (Date.now() >= verificationDeadline) {
            throw new Error("Website verification is still pending. Check the open tab before retrying.");
          }
          await sleep(500);
          continue;
        }
        // Give a still-parsing page one more sample to initialize its fragment
        // before binding the exact URL. Linked actions never rebind.
        if (result === "streaming") {
          if (expectedUrl || streamingUrl) return tab;
          streamingUrl = tab.url;
        } else if (complete || result === true) return tab;
        nextProbe = Date.now() + 1000;
      }
    }
    await sleep(250);
  }
  throw new Error("The requested website did not finish loading.");
}

async function openOrReuseSiteTab(params, { allowTitle = true } = {}) {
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
  const searchKey = youtubeSearchKey(destination.href);
  function sameDestination(current) {
    if (openWhatsApp) return current.origin === destination.origin;
    if (current.href === destination.href) return true;
    return searchKey !== null && youtubeSearchKey(current.href) === searchKey;
  }
  const samePage = matches.filter(tab => {
    const current = new URL(tab.url);
    return sameDestination(current);
  });
  const existing = preferLoadedTab(samePage) || preferLoadedTab(matches);
  if (existing && Number.isInteger(existing.id)) {
    const navigate = (openWhatsApp || !params.reuseOnly) && !sameDestination(new URL(existing.url));
    const previousUrl = navigate ? existing.url : undefined;
    if (navigate) {
      await api.tabs.update(existing.id, { url: destination.href, active: true });
    } else if (!existing.active || existing.discarded || existing.frozen) {
      await api.tabs.update(existing.id, { active: true });
    }
    // Each window has an active tab. Activating a tab alone does not bring
    // that window forward for the next browser action.
    if (Number.isInteger(existing.windowId)) {
      const [front] = await api.tabs.query({ active: true, lastFocusedWindow: true });
      if (front?.windowId !== existing.windowId) {
        await api.windows.update(existing.windowId, { focused: true });
      }
    }
    const ready = await waitForBrowserTab(existing.id, {
      allowTitle, previousUrl, searchKey: navigate || sameDestination(new URL(existing.url)) ? searchKey : null,
    });
    return { opened: true, reusedTab: true, url: navigate ? destination.href : existing.url, tabId: existing.id, currentUrl: ready.url };
  }

  const created = await api.tabs.create({ url: destination.href, active: true });
  if (!Number.isInteger(created.id)) throw new Error("The browser did not create the requested tab.");
  const ready = await waitForBrowserTab(created.id, { allowTitle, searchKey });
  return { opened: true, reusedTab: false, url: destination.href, tabId: created.id, currentUrl: ready.url };
}

// Both page functions run in the browser's isolated extension context. Only
// an ID and playback evidence leave the page. No cookies, media or page text.
async function findYouTubeVideo(query) {
  const words = text => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) || [];
  const required = words(query).filter(word => !/^(?:the|a|an|by|song|track|official|video|music|please)$/.test(word));
  if (!required.length) return { error: "Give me a more specific YouTube title or channel." };
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    const url = new URL(location.href);
    if (url.origin !== "https://www.youtube.com" || url.pathname !== "/results" ||
        url.searchParams.get("search_query") !== query) return { error: "The YouTube search changed. I stopped." };
    const results = document.querySelectorAll("ytd-video-renderer a#video-title[href]");
    for (const link of Array.from(results).slice(0, 12)) {
      if (!link.getClientRects().length || link.closest("ytd-ad-slot-renderer, ytd-promoted-video-renderer, [hidden]")) continue;
      const target = new URL(link.href);
      const id = target.searchParams.get("v");
      if (target.origin !== url.origin || target.pathname !== "/watch" || !/^[\w-]{11}$/.test(id || "")) continue;
      const title = words(link.textContent || link.title || "");
      const channel = words(link.closest("ytd-video-renderer")?.querySelector("ytd-channel-name")?.textContent || "");
      if (required.some(word => title.includes(word)) &&
          required.every(word => title.includes(word) || channel.includes(word))) return { videoId: id };
    }
    await new Promise(resolve => setTimeout(resolve, 180));
  }
  return { error: "I couldn't match the YouTube title and channel. Check the search results or give me a more precise title." };
}

async function verifyYouTubePlayer(videoId) {
  const deadline = Date.now() + 12000;
  let previous, player, attempted = false;
  while (Date.now() < deadline) {
    const url = new URL(location.href);
    if (url.origin !== "https://www.youtube.com" || url.pathname !== "/watch" ||
        url.searchParams.get("v") !== videoId) return { error: "The selected video changed. I stopped." };
    const movie = document.getElementById("movie_player");
    const video = movie?.querySelector("video.html5-main-video");
    if (!video || movie.matches(".ad-showing, .ad-interrupting") || video.seeking || video.ended) {
      previous = undefined;
    } else if (video.paused) {
      previous = undefined;
      if (!attempted && video.readyState >= 1) {
        attempted = true;
        video.play().catch(() => {}); // Check the player itself, even if play() resolves.
      }
    } else if (video.readyState >= 2) {
      const delta = video.currentTime - previous;
      if (player === video && delta > 0 && delta < 2) return { playing: true, videoId, advancedSeconds: delta };
      previous = video.currentTime;
      player = video;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return { error: "I opened the video but couldn't verify playback. Check YouTube for a prompt, ad or blocked playback." };
}

async function playYouTubeResult(url) {
  const page = new URL(url);
  const query = page.searchParams.get("search_query");
  if (page.origin !== "https://www.youtube.com" || page.pathname !== "/results" ||
      !query?.trim() || query.length > 200 || page.username || page.password) throw new Error("Invalid YouTube request.");
  const { currentUrl, ...opened } = await openOrReuseSiteTab({ url: page.href }, { allowTitle: false });
  const tabId = opened.tabId;
  if (!await api.permissions.contains({ origins: ["https://www.youtube.com/*"] })) {
    throw new Error("YouTube search opened. On that tab, open SIA Companion and choose “Allow this site for SIA”, then repeat the request.");
  }
  async function run(func, value) {
    const [frame] = await api.scripting.executeScript({ target: { tabId }, func, args: [value] });
    if (!frame?.result || frame.result.error) throw new Error(frame?.result?.error || "YouTube did not confirm the request.");
    return frame.result;
  }
  const { videoId } = await run(findYouTubeVideo, query);
  if (!/^[\w-]{11}$/.test(videoId || "")) throw new Error("No valid YouTube result.");
  const current = await api.tabs.get(tabId);
  // YouTube replaces %20 with + in the address bar during hydration.
  const location = new URL(current.url);
  if (location.origin !== page.origin || location.pathname !== page.pathname ||
      location.searchParams.get("search_query") !== query || current.pendingUrl || !current.active) {
    throw new Error("The active YouTube search changed. I stopped.");
  }
  await updateTabAndWait(tabId, { url: "https://www.youtube.com/watch?v=" + videoId });
  const evidence = await run(verifyYouTubePlayer, videoId);
  return { ...opened, ...evidence };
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
  const number = params.number && /^[1-9]\d{6,14}$/.test(numberInput) ? numberInput : normalizeWhatsAppNumber(numberInput);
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
    if (reuseWhatsApp && number) {
      const current = await api.tabs.sendMessage(target.id, { type: "SIA_WA_CHECK_NUMBER", number, select: true });
      if (current?.error) throw new Error(current.error);
      if (current?.occupied) throw new Error("WhatsApp is busy or has a draft. I left it untouched.");
      if (current?.matches !== true) {
        // Only a directory miss permits navigation, never a failed identity
        // check or an interrupted operation. No send is replayed.
        if (current?.canNavigate !== true || current.matches !== false || current.occupied !== false) {
          throw new Error("The current WhatsApp chat could not be verified. No message was sent.");
        }
        await updateTabAndWait(target.id, { url: destination, active: true });
        await waitForReady(target.id);
      }
    }
    const result = await api.tabs.sendMessage(target.id, {
      type: "SIA_WA_SEND", params: { to, message, number }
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
      reject(new Error("Browser tab navigation timed out. Check the tab before retrying."));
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

