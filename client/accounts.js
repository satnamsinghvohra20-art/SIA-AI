"use strict";

const byId = id => document.getElementById(id);
const view = document.body.dataset.view;
const stamp = value => new Date(value).toLocaleString();
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function note(message = "", error = false) {
  const panel = byId("notice");
  panel.hidden = !message;
  panel.textContent = message;
  panel.classList.toggle("error", error);
}
function failure(error) { note(error.message || "Request failed. Please try again.", true); }
function identityChanged() {
  try { localStorage.setItem("sia-account-changed", String(Date.now())); } catch { /* Storage is optional. */ }
}
async function api(path, body) {
  const res = await fetch("/api/accounts/" + path, {
    method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (res.status === 401 && view !== "google") location.replace("/");
    throw new Error(data?.error || "SIA could not complete the request.");
  }
  return data;
}
async function busy(button, run) {
  if (button.disabled) return;
  button.disabled = true;
  try { await run(); }
  catch (error) { failure(error); }
  finally { button.disabled = false; }
}

byId("signout")?.addEventListener("click", event => busy(event.currentTarget, async () => {
  await api("logout", {});
  identityChanged();
  location.replace("/");
}));
window.addEventListener("storage", event => { if (event.key === "sia-account-changed") location.replace("/"); });
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

async function startGoogle() {
  byId("retry").onclick = () => location.reload();
  function problem(error) {
    byId("google-progress").textContent = "";
    byId("google-button").replaceChildren();
    byId("retry").hidden = false;
    failure(error);
  }
  try {
    const { clientId, nonce } = await api("challenge", {});
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load Google sign-in. Check your connection and try again."));
      document.head.append(script);
    });
    window.google.accounts.id.initialize({
      client_id: clientId, nonce, auto_select: false,
      callback: async response => {
        byId("google-progress").textContent = "Verifying your Google account…";
        try {
          await api("google", { credential: response.credential, nonce });
          identityChanged();
          location.replace("/member.html");
        } catch (error) { problem(error); }
      },
    });
    window.google.accounts.id.renderButton(byId("google-button"), { type: "standard", theme: "outline", size: "large", text: "signin_with" });
    byId("google-progress").textContent = "";
  } catch (error) { problem(error); }
}

async function startOwner() {
  let accounts = [];
  let configured = "";
  let refreshed;
  const active = account => account.sessions.filter(item => item.status === "active" && item.expiresAt > Date.now());
  function actionButton(account, label, action, sessionId) {
    const button = el("button", label, action === "approve" ? "primary" : "danger");
    button.onclick = () => busy(button, async () => {
      if (!window.confirm(label + " for " + account.email + " in SIA?")) return;
      await api("admin/manage", { accountId: account.id, action, sessionId });
      await refresh();
      note("Updated SIA access for " + account.email + ".");
    });
    return button;
  }
  function render() {
    const search = byId("search").value.trim().toLowerCase();
    const filter = byId("filter").value;
    byId("total").textContent = accounts.length;
    byId("pending").textContent = accounts.filter(item => item.access === "pending").length;
    byId("active").textContent = accounts.reduce((n, item) => n + active(item).length, 0);
    const list = byId("accounts");
    const expanded = new Set([...list.querySelectorAll("details[open]")].map(node => node.dataset.account));
    list.replaceChildren();
    for (const account of accounts) {
      if (search && !(account.name + " " + account.email).toLowerCase().includes(search)) continue;
      const count = active(account).length;
      if (filter === "active" ? !count : filter !== "all" && filter !== account.access) continue;
      const card = el("article", undefined, "card");
      const row = el("div", undefined, "row");
      const identity = el("div", undefined, "identity");
      const title = el("h2", account.name || account.email);
      title.append(el("span", account.access, "badge " + account.access));
      identity.append(title);
      if (account.name) identity.append(el("div", account.email));
      identity.append(el("small", "Last sign-in · " + stamp(account.lastLogin)));
      row.append(identity);
      if (account.access !== "approved") row.append(actionButton(account, "Approve", "approve"));
      if (count) row.append(actionButton(account, "Sign out all", "revokeAll"));
      if (account.access !== "blocked") row.append(actionButton(account, "Block", "block"));
      const history = el("details");
      history.dataset.account = account.id;
      history.open = expanded.has(account.id);
      history.append(el("summary", "Sign-in history · " + account.loginCount + " total · " + count + " active"));
      for (const item of account.sessions) {
        const line = el("div", undefined, "session");
        const text = el("div", "Signed in " + stamp(item.startedAt));
        const status = item.endedAt ? item.status : item.expiresAt <= Date.now() ? "expired" : item.status;
        text.append(el("span", status, "badge " + status));
        text.append(el("small", (item.endedAt || status === "expired" ? "Ended " : "Expires ") + stamp(item.endedAt || item.expiresAt)));
        line.append(text);
        if (status === "active") line.append(actionButton(account, "Sign out", "revoke", item.id));
        history.append(line);
      }
      card.append(row, history);
      list.append(card);
    }
    if (!list.children.length) list.append(el("p", accounts.length ? "No matching accounts." : "No Google accounts have signed in yet.", "card"));
    byId("snapshot").textContent = "Last checked " + stamp(refreshed);
  }
  async function refresh(reset = false) {
    const requestNumber = ++refreshVersion;
    const data = await api("admin");
    if (requestNumber !== refreshVersion) return;
    accounts = data.accounts;
    refreshed = Date.now();
    if (reset || byId("client-id").value === configured) byId("client-id").value = data.clientId;
    configured = data.clientId;
    byId("setup-state").textContent = configured ? "Configured" : "Set up";
    byId("disable").hidden = !configured;
    if (reset) byId("setup").open = !configured;
    byId("owner").hidden = false;
    render();
  }
  async function save(clientId) {
    if (!byId("password").reportValidity()) return;
    if (configured && configured !== clientId && !confirm("This signs all Google members out of SIA. Continue?")) return;
    try {
      await api("admin/setup", { clientId, password: byId("password").value });
      await refresh(true);
      note(clientId ? "Client ID saved. Test a real Google sign-in in a separate browser profile." : "Google sign-in disabled.");
    } finally { byId("password").value = ""; }
  }
  let refreshVersion = 0;
  byId("origin").textContent = location.origin;
  byId("copy-origin").onclick = event => busy(event.currentTarget, async () => {
    await navigator.clipboard.writeText(location.origin);
    note("Website origin copied.");
  });
  byId("configuration").onsubmit = event => {
    event.preventDefault();
    busy(event.currentTarget.querySelector('[type="submit"]'), () => save(byId("client-id").value.trim()));
  };
  byId("disable").onclick = event => busy(event.currentTarget, () => save(""));
  byId("refresh").onclick = event => busy(event.currentTarget, async () => { note(); await refresh(); });
  byId("search").oninput = render;
  byId("filter").onchange = render;
  await refresh(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh().catch(failure);
  });
}

async function startMember() {
  let chats = [];
  let selected = "";
  const selector = byId("chats");
  const input = byId("message");
  const thread = byId("messages");
  function select(id) {
    const current = chats.find(item => item.id === id);
    selected = current?.id || "";
    selector.replaceChildren(new Option("New chat", ""), ...chats.map(item => new Option(item.title, item.id)));
    selector.value = selected;
    byId("delete").disabled = !current;
    input.value = "";
    thread.replaceChildren();
    if (!current) thread.append(el("p", "What would you like to talk about?"));
    for (const message of current?.messages || []) {
      const turn = el("article", undefined, "turn " + message.role);
      turn.append(el("small", (message.role === "user" ? "You" : "SIA") + " · " + stamp(message.at)), document.createTextNode(message.content));
      thread.append(turn);
    }
    thread.scrollTop = thread.scrollHeight;
  }
  async function load() {
    const data = await api("current");
    if (data.role !== "member") return location.replace("/");
    const profile = data.profile;
    byId("member-name").textContent = profile.name ? "Hi, " + profile.name : "SIA chat";
    byId("email").textContent = profile.email;
    byId("member").hidden = false;
    byId("waiting").hidden = profile.access === "approved";
    byId("workspace").hidden = profile.access !== "approved";
    if (profile.access === "approved") {
      chats = (await api("chats")).chats;
      select(chats[0]?.id);
    }
  }
  byId("recheck").onclick = event => busy(event.currentTarget, load);
  selector.onchange = () => select(selector.value);
  byId("new-chat").onclick = () => select("");
  byId("delete").onclick = async () => {
    if (!selected || !confirm("Delete this SIA chat?")) return;
    const chatId = selected;
    try {
      await api("delete-chat", { chatId });
      chats = chats.filter(item => item.id !== chatId);
      select(chats[0]?.id);
    } catch (error) { failure(error); }
  };
  byId("send-form").onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    busy(byId("send"), async () => {
      input.disabled = selector.disabled = byId("new-chat").disabled = byId("delete").disabled = true;
      note("SIA is replying…");
      try {
        const { chat } = await api("chat", { message: input.value, chatId: selected });
        chats = [chat, ...chats.filter(item => item.id !== chat.id)];
        select(chat.id);
        note();
      } finally {
        input.disabled = selector.disabled = byId("new-chat").disabled = false;
        byId("delete").disabled = !selected;
        input.focus();
      }
    });
  };
  await load();
  const signedInAs = byId("email").textContent;
  async function checkAccess() {
    if (document.hidden) return;
    const current = await api("current");
    if (current.role !== "member" || current.profile.email !== signedInAs) return location.replace("/");
    if ((current.profile.access === "approved") !== byId("waiting").hidden) await load();
  }
  document.addEventListener("visibilitychange", () => { checkAccess().catch(failure); });
  setInterval(() => { checkAccess().catch(failure); }, 60000);
}

const start = { google: startGoogle, member: startMember, owner: startOwner };
start[view]().catch(failure);
