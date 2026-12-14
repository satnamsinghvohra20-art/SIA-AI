const api = globalThis.browser || globalThis.chrome;
const status = document.getElementById("status");
const session = document.getElementById("session");
const copy = document.getElementById("copy");
const siteLabel = document.getElementById("site");
const siteAccess = document.getElementById("site-access");

async function showStatus() {
  const connection = await api.runtime.sendMessage({ type: "SIA_STATUS" }).catch(() => null);
  if (connection?.connected) {
    status.textContent = "Connected to SIA.";
    session.textContent = "Session ID for the Android companion:";
    const code = document.createElement("code");
    code.textContent = connection.sessionId;
    session.append(document.createElement("br"), code);
    copy.hidden = false;
    copy.onclick = async () => {
      await navigator.clipboard.writeText(connection.sessionId);
      copy.textContent = "Copied";
    };
  } else {
    status.textContent = "Not connected yet. Open SIA in this browser, sign in, then reload the page.";
  }

  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  let page;
  try { page = new URL(String(tab?.url || "")); } catch (_) { page = null; }
  if (!page || !["http:", "https:"].includes(page.protocol)) {
    siteLabel.textContent = "Open a regular website to manage per-site SIA access.";
    siteAccess.hidden = true;
    return;
  }
  const pattern = `${page.origin}/*`;
  const allowed = await api.permissions.contains({ origins: [pattern] }).catch(() => false);
  siteLabel.textContent = `Current site: ${page.hostname}. ${allowed ? "SIA access is enabled." : "SIA access is off."}`;
  siteLabel.className = "site";
  siteAccess.hidden = false;
  siteAccess.textContent = allowed ? "Revoke access to this site" : "Allow this site for SIA";
  siteAccess.className = allowed ? "secondary" : "";
  siteAccess.onclick = async () => {
    try {
      const changed = await (allowed
        ? api.permissions.remove({ origins: [pattern] })
        : api.permissions.request({ origins: [pattern] }));
      if (changed) {
        await showStatus();
      } else {
        siteLabel.textContent = `SIA access to ${page.hostname} was not changed.`;
      }
    } catch (_) {
      siteLabel.textContent = `The browser did not change SIA's access to ${page.hostname}.`;
    }
  };
}

showStatus();
