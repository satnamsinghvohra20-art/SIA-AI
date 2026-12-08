(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (window.__siaCompanionPaired) return;
  window.__siaCompanionPaired = true;
  async function pair() {
    try {
      const response = await fetch("/api/browser-companion/pair", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}"
      });
      if (!response.ok) throw new Error("Pairing request returned " + response.status);
      const payload = await response.json();
      await api.runtime.sendMessage({ type: "SIA_PAIR", origin: location.origin, sessionId: payload.sessionId, pairToken: payload.pairToken });
    } catch (error) {
      console.warn("[SIA Companion] Pairing unavailable:", error.message);
    }
  }
  api.runtime.onMessage.addListener((message) => {
    if (message && message.type === "SIA_REPAIR") pair();
  });
  pair();
})();

