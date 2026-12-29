const api = globalThis.browser || globalThis.chrome;
const status = document.getElementById("status");
const session = document.getElementById("session");
const copy = document.getElementById("copy");
const reconnect = document.getElementById("reconnect");
const siteLabel = document.getElementById("site");
const siteAccess = document.getElementById("site-access");
const allStatus = document.getElementById("all-status");
const allowAll = document.getElementById("allow-all");
const removeAll = document.getElementById("remove-all");
const accessMessage = document.getElementById("access-message");
const webOrigins = ["http://*/*", "https://*/*"];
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

}

async function showAccess() {
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  let page;
  try { page = new URL(String(tab?.url || "")); } catch (_) { page = null; }
  setupWhatsAppCheck(page?.origin === "https://web.whatsapp.com" ? tab : null);
  siteAccess.hidden = allowAll.hidden = removeAll.hidden = true;
  let granted;
  try {
    const flags = await Promise.all(webOrigins.map(origin => api.permissions.contains({ origins: [origin] })));
    granted = webOrigins.filter((_, index) => flags[index]);
  } catch {
    allStatus.textContent = "Could not verify browser permissions. Reopen SIA Companion.";
    siteLabel.textContent = "";
    return;
  }
  const all = granted.length === webOrigins.length;
  allStatus.textContent = all ? "All websites enabled (HTTP and HTTPS)"
    : granted.length ? "All " + granted[0].split(":")[0].toUpperCase() + " websites enabled only"
    : "All-site access is off";
  allowAll.hidden = all;
  removeAll.hidden = !granted.length;
  allowAll.onclick = () => changeAccess(webOrigins, true);
  removeAll.onclick = () => changeAccess(granted, false);
  if (!page || !["http:", "https:"].includes(page.protocol)) {
    siteLabel.textContent = "Browser pages and local files are excluded.";
    return;
  }
  const pattern = `${page.origin}/*`;
  const allowed = await api.permissions.contains({ origins: [pattern] }).catch(() => null);
  if (allowed === null) {
    siteLabel.textContent = "Could not check access to " + page.hostname + ".";
    return;
  }
  siteLabel.textContent = page.hostname + (allowed ? " · Allowed" : " · Access off");
  if (granted.includes(page.protocol + "//*/*")) {
    if (!allowed) siteLabel.textContent += " · Check this site's browser restrictions.";
    return;
  }
  if (allowed && api.runtime.getManifest().host_permissions?.includes(pattern)) {
    siteLabel.textContent += " · Required for this integration.";
    return;
  }
  siteAccess.hidden = false;
  siteAccess.textContent = allowed ? "Revoke access to this site" : "Allow this site for SIA";
  siteAccess.onclick = () => changeAccess([pattern], !allowed);
}

async function changeAccess(origins, enable) {
  if (allowAll.disabled) return;
  allowAll.disabled = removeAll.disabled = siteAccess.disabled = true;
  accessMessage.textContent = "";
  try {
    // Keep the browser permission request inside the user's click. Never
    // request access on connection, on page load or via a server message.
    const changed = await (enable ? api.permissions.request({ origins }) : api.permissions.remove({ origins }));
    if (!changed) accessMessage.textContent = "The browser declined the change.";
  } catch {
    accessMessage.textContent = "The browser could not change access. Check your extension settings.";
  } finally {
    // Report the actual grants, including partial grants and a cancelled prompt.
    await showAccess();
    allowAll.disabled = removeAll.disabled = siteAccess.disabled = false;
  }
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

showAccess();
showStatus();
