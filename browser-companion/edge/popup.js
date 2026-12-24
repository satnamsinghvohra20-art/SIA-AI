const api = globalThis.browser || globalThis.chrome;
const status = document.getElementById("status");
const session = document.getElementById("session");
const copy = document.getElementById("copy");
const reconnect = document.getElementById("reconnect");
const siteLabel = document.getElementById("site");
const siteAccess = document.getElementById("site-access");
const versionLabel = document.getElementById("version");
if (versionLabel) {
  const version = api.runtime.getManifest?.().version || "unknown";
  versionLabel.textContent = `Version ${version}`;
}

function setupWhatsAppCheck(tab) {
  const section = document.getElementById("wa-check");
  if (!section) return;
  section.hidden = !tab;
  if (!tab) return;
  const field = document.getElementById("wa-phone");
  const button = document.getElementById("wa-verify");
  const find = document.getElementById("wa-find");
  const result = document.getElementById("wa-result");
  const past = document.getElementById("wa-text");
  const receipts = document.getElementById("wa-receipts");
  const summary = document.getElementById("wa-summary");
  past.oninput = () => { summary.textContent = ""; };
  receipts.onclick = async () => {
    receipts.disabled = past.disabled = button.disabled = find.disabled = true;
    try {
      const text = past.value.trim();
      const check = await api.tabs.sendMessage(tab.id, { type: "SIA_WA_RECEIPTS", text });
      if (!check || check.error) throw new Error(check?.error || "The WhatsApp helper is unavailable.");
      const details = text ? check.matching + " matching. " : check.readable + " text messages. ";
      const draft = check.hasDraft ? " Draft present." : "";
      const panel = check.panel ? " Contact info open." : check.directory ? " New chat open." : "";
      summary.textContent = check.checked + " outgoing checked. " + details + check.confirmed +
        " with a sent or delivered mark." + draft + panel + " No message sent.";
    } catch (error) {
      summary.textContent = error.message || "Could not read WhatsApp receipts.";
    } finally {
      receipts.disabled = past.disabled = button.disabled = find.disabled = false;
    }
  };
  field.oninput = () => { result.textContent = ""; };
  button.onclick = () => check(false);
  find.onclick = () => check(true);
  async function check(select) {
    const name = field.value.normalize("NFKC").trim();
    const raw = name.replace(/[\u200b\u200e\u200f\u061c\u2060\ufeff\s().‐‑‒–—−-]/g, "");
    const byName = /\p{L}/u.test(name) && !/^\+/.test(name);
    const number = /^0?[6-9]\d{9}$/.test(raw) ? "91" + raw.slice(-10) : raw.replace(/^(?:\+|00)/, "");
    if (!byName && !/^[1-9]\d{6,14}$/.test(number)) {
      result.textContent = "Enter the number with its country code.";
      return;
    }
    button.disabled = find.disabled = field.disabled = receipts.disabled = true;
    result.textContent = select ? "Finding the chat in WhatsApp…" : "Checking the open chat…";
    try {
      const info = await api.tabs.sendMessage(tab.id, { type: "SIA_WA_READY" });
      if (!info?.ready || info.version !== api.runtime.getManifest().version) {
        result.textContent = "The WhatsApp helper isn't ready. Wait for WhatsApp to finish loading.";
        return;
      }
      const check = await api.tabs.sendMessage(tab.id, byName
        ? { type: "SIA_WA_CHECK_NAME", name, select }
        : { type: "SIA_WA_CHECK_NUMBER", number, select });
      result.textContent = check?.error || (check?.occupied ? "WhatsApp is busy or has a draft."
        : byName ? (check?.matches ? "Name matched in the chat title. No message sent." : "Different chat name. No message sent.")
        : check?.matches ? "Full number matched in " + check.source + ". No message sent."
        : check?.source ? "Different number in " + check.source + ". No message sent."
        : check?.canNavigate ? "No unique result in WhatsApp. No message sent."
        : "I couldn't read a full number. Open a direct chat and check Contact info.");
    } catch {
      result.textContent = "Unable to reach the WhatsApp page helper. Reconnect SIA Companion.";
    } finally {
      button.disabled = find.disabled = field.disabled = receipts.disabled = false;
    }
  }
}

async function showStatus({ autoReconnect = true } = {}) {
  let connection = await api.runtime.sendMessage({ type: "SIA_STATUS" }).catch(() => null);
  if (!connection?.connected && autoReconnect) {
    status.textContent = "Reconnecting to SIA through an open tab…";
    connection = await api.runtime.sendMessage({ type: "SIA_RECONNECT" })
      .catch((error) => ({ connected: false, error: error.message }));
  }
  session.replaceChildren();
  reconnect.hidden = Boolean(connection?.connected);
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
    status.textContent = connection?.error || "Not connected to SIA yet.";
    copy.hidden = true;
  }

  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  let page;
  try { page = new URL(String(tab?.url || "")); } catch (_) { page = null; }
  setupWhatsAppCheck(page?.origin === "https://web.whatsapp.com" ? tab : null);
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

reconnect.addEventListener("click", async () => {
  reconnect.disabled = true;
  reconnect.textContent = "Reconnecting…";
  status.textContent = "Asking the open SIA tab to reconnect…";
  const result = await api.runtime.sendMessage({ type: "SIA_RECONNECT" }).catch((error) => ({ connected: false, error: error.message }));
  if (result?.connected) {
    await showStatus({ autoReconnect: false });
  } else {
    status.textContent = result?.error || "Could not reconnect. Refresh the existing SIA tab and retry.";
  }
  reconnect.disabled = false;
  reconnect.textContent = "Reconnect to SIA";
  reconnect.hidden = Boolean(result?.connected);
});

showStatus();
