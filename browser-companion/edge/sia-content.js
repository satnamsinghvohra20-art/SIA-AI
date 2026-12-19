(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (window.__siaCompanionPairingInstalled) return;
  window.__siaCompanionPairingInstalled = true;
  let retryDelay = 1000;
  let retryTimer = null;
  let pairingPromise = null;
  let pairedSessionId = "";
  let connectionCheckPromise = null;

  function scheduleRetry() {
    if (retryTimer) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, 30_000);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      pair();
    }, delay);
  }

  function pair() {
    if (pairingPromise) return pairingPromise;
    pairingPromise = (async () => {
      try {
        const response = await fetch("/api/browser-companion/pair", {
          method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}"
        });
        if (!response.ok) throw new Error("Pairing request returned " + response.status);
        const payload = await response.json();
        if (!payload.sessionId || !payload.pairToken) throw new Error("Pairing response was incomplete.");
        const result = await api.runtime.sendMessage({ type: "SIA_PAIR", origin: location.origin, sessionId: payload.sessionId, pairToken: payload.pairToken });
        if (!result?.ok) throw new Error(result?.error || "The browser connection did not open.");
        pairedSessionId = payload.sessionId;
        retryDelay = 1000;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = null;
        return { ok: true, sessionId: pairedSessionId };
      } catch (error) {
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
    if (retryTimer) return Promise.resolve({ ok: false, retrying: true });
    if (connectionCheckPromise) return connectionCheckPromise;
    connectionCheckPromise = (async () => {
      if (!pairedSessionId) return pair();
      try {
        const state = await api.runtime.sendMessage({ type: "SIA_SESSION_CONNECTION_STATUS", sessionId: pairedSessionId });
        if (state?.connected) return { ok: true, sessionId: pairedSessionId };
      } catch (_) {
        // A restarted extension worker can lose its socket map. Re-pair below.
      }
      return pair();
    })().finally(() => {
      connectionCheckPromise = null;
    });
    return connectionCheckPromise;
  }
  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
  pair();
  setInterval(checkConnection, 10_000);
})();

