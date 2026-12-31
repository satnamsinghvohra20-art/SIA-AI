(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (!["https://sia-production-b745073e.up.railway.app", "https://sia-ai-b56c.onrender.com"].includes(location.origin)) return;
  const version = api.runtime.getManifest?.().version || "current";
  if (window.__siaCompanionPairingInstalled === version) return;
  window.__siaCompanionPairingInstalled = version;
  let retryDelay = 1000;
  let retryTimer = null;
  let pairingPromise = null;
  let pairedSessionId = "";
  let connectionCheckPromise = null;
  let heartbeat = null;
  let stopped = false;
  const extensionId = api.runtime.id;

  // An extension update can leave timers alive in the old document. They
  // cannot use the replacement worker and must stop requesting pair tokens.
  function retired(error) {
    if (stopped) return true;
    let invalid = window.__siaCompanionPairingInstalled !== version ||
      /extension context invalidated/i.test(error?.message || "");
    try { invalid ||= Boolean(extensionId && api.runtime?.id !== extensionId); }
    catch { invalid = true; }
    if (!invalid) return false;
    stopped = true;
    if (heartbeat !== null) clearInterval(heartbeat);
    if (retryTimer !== null) clearTimeout(retryTimer);
    pairedSessionId = "";
    return true;
  }

  function scheduleRetry() {
    if (retryTimer) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, 30_000);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      pair();
    }, delay);
  }

  // A suspended extension worker may never reply. Bound only the connection
  // messages, never a user command. Ignore a late reply after the deadline.
  async function askWorker(message, timeoutMs) {
    const signal = AbortSignal.timeout(timeoutMs);
    let expire;
    const deadline = new Promise((_, reject) => {
      expire = () => reject(new Error("SIA Companion did not respond in time."));
      signal.addEventListener("abort", expire, { once: true });
    });
    try {
      return await Promise.race([api.runtime.sendMessage(message), deadline]);
    } finally {
      signal.removeEventListener("abort", expire);
    }
  }

  function pair() {
    if (retired()) return Promise.resolve({ ok: false, retired: true });
    if (pairingPromise) return pairingPromise;
    pairingPromise = (async () => {
      try {
        const response = await fetch("/api/browser-companion/pair", {
          method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}",
          signal: AbortSignal.timeout(8_000)
        });
        if (!response.ok) throw new Error("Pairing request returned " + response.status);
        const payload = await response.json();
        if (retired()) return { ok: false, retired: true };
        if (!payload.sessionId || !payload.pairToken) throw new Error("Pairing response was incomplete.");
        // Allow the worker's ten-second socket handshake to finish first.
        const result = await askWorker({ type: "SIA_PAIR", origin: location.origin, sessionId: payload.sessionId, pairToken: payload.pairToken }, 12_000);
        if (retired()) return { ok: false, retired: true };
        if (!result?.ok) throw new Error(result?.error || "The browser connection did not open.");
        pairedSessionId = payload.sessionId;
        retryDelay = 1000;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = null;
        return { ok: true, sessionId: pairedSessionId };
      } catch (error) {
        if (retired(error)) return { ok: false, retired: true };
        console.warn("[SIA Companion] Pairing unavailable:", error.message);
        scheduleRetry();
        return { ok: false, error: error.message };
      }
    })().finally(() => {
      pairingPromise = null;
    });
    return pairingPromise;
  }

  function checkConnection() {
    if (retired()) return Promise.resolve({ ok: false, retired: true });
    if (retryTimer) return Promise.resolve({ ok: false, retrying: true });
    if (connectionCheckPromise) return connectionCheckPromise;
    connectionCheckPromise = (async () => {
      if (!pairedSessionId) return pair();
      try {
        const state = await askWorker({ type: "SIA_SESSION_CONNECTION_STATUS", sessionId: pairedSessionId }, 3_000);
        if (state?.connected) return { ok: true, sessionId: pairedSessionId };
      } catch (error) {
        if (retired(error)) return { ok: false, retired: true };
        // A restarted extension worker can lose its socket map. Re-pair below.
      }
      return pair();
    })().finally(() => {
      connectionCheckPromise = null;
    });
    return connectionCheckPromise;
  }
  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (retired()) return false;
    if (message && message.type === "SIA_REPAIR") {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      pair().then(sendResponse);
      return true;
    }
    if (message && message.type === "SIA_SESSION_STATUS") {
      sendResponse({ sessionId: pairedSessionId });
      return false;
    }
  });
  // The browser can suspend the page's timer. Check as soon as it returns.
  // This requests only a session status or a fresh pairing, never a task.
  function resume() {
    if (retired() || globalThis.document?.hidden) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    return checkConnection();
  }
  window.addEventListener?.("pageshow", resume);
  window.addEventListener?.("online", resume);
  window.addEventListener?.("focus", resume);
  globalThis.document?.addEventListener?.("visibilitychange", resume);
  pair();
  heartbeat = setInterval(checkConnection, 10_000);
})();

