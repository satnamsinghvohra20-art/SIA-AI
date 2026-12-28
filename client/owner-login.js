"use strict";

const statusText = document.getElementById("status");
const button = document.getElementById("google-button");
const retry = document.getElementById("retry");
const remember = document.getElementById("remember");
remember.checked = false;
retry.onclick = () => location.replace("/");
window.addEventListener("storage", event => {
  if (event.key === "sia-account-changed") location.replace("/");
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

async function submit(path, body) {
  const response = await fetch("/api/accounts/" + path, {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1" },
    body: JSON.stringify(body), signal: globalThis.AbortSignal?.timeout?.(22000),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 409) {
    location.replace("/");
    return;
  }
  if (!response.ok || !result) throw new Error(result?.error || "Sign-in is unavailable. Please try again.");
  return result;
}

function problem(error) {
  button.replaceChildren();
  button.hidden = true;
  statusText.textContent = error.message || "Google sign-in could not start.";
  statusText.className = "error";
  retry.hidden = false;
}

function loadGoogle() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = setTimeout(() => reject(new Error("Google sign-in timed out.")), 20000);
    script.onload = () => { clearTimeout(timeout); resolve(); };
    script.onerror = () => { clearTimeout(timeout); reject(new Error("Google sign-in could not load.")); };
    script.src = "https://accounts.google.com/gsi/client";
    document.head.append(script);
  });
}

async function start() {
  const [challenge] = await Promise.all([submit("challenge", {}), loadGoogle()]);
  if (!challenge) return;
  const provider = window.google?.accounts?.id;
  if (!provider) throw new Error("Google sign-in is unavailable.");
  let used = false;
  provider.initialize({
    client_id: challenge.clientId, nonce: challenge.nonce, ux_mode: "popup",
    auto_select: false, button_auto_select: false,
    callback: async response => {
      if (used) return;
      used = true;
      remember.disabled = true;
      button.replaceChildren();
      button.hidden = true;
      statusText.textContent = "Checking your account…";
      try {
        if (!response?.credential) throw new Error("Please choose your Google account again.");
        const result = await submit("google", {
          nonce: challenge.nonce, credential: response.credential, rememberDevice: remember.checked,
        });
        if (!["owner", "member"].includes(result?.role)) throw new Error("This Google account does not have access to Sia.");
        try { localStorage.setItem("sia-account-changed", String(Date.now())); } catch { /* optional */ }
        location.replace("/");
      } catch (error) { problem(error); }
    },
  });
  const width = Math.min(400, button.clientWidth);
  provider.renderButton(button, { type: "standard", theme: "outline", shape: "pill",
    text: "continue_with", size: "large", width });
  statusText.textContent = "";
}
start().catch(problem);
