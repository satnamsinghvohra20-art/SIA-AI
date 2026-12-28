"use strict";

const byId = id => document.getElementById(id);
const view = document.body.dataset.view;
let memberSession;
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
function showSession(id, session) {
  const info = byId(id);
  info.classList.toggle("remembered", session?.remembered === true);
  if (session?.remembered === true) {
    info.textContent = "Remembered in this browser until " + stamp(session.expiresAt) + ". Sign out to forget this device.";
  } else if (session?.remembered === false) {
    info.textContent = "This browser session only. Sign out when you finish.";
  } else {
    info.textContent = "Signed in before device preferences were available. Sign out and back in to choose.";
  }
}
function identityChanged() {
  try { sessionStorage.removeItem("sia-member-view"); } catch { /* Storage is optional. */ }
  try { localStorage.setItem("sia-account-changed", String(Date.now())); } catch { /* Storage is optional. */ }
}
async function api(path, body) {
  const res = await fetch("/api/accounts/" + path, {
    method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin",
    keepalive: path === "presence" && body?.visible === false,
    signal: (path === "admin" || path === "presence" || path.includes("support")) && globalThis.AbortSignal?.timeout
      ? AbortSignal.timeout(12000) : undefined,
    headers: { "Content-Type": "application/json", "X-SIA-Accounts": "1",
      ...(memberSession ? { "X-SIA-Member-Session": memberSession } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (res.status === 401 && (view === "owner" || view === "member") &&
        !(path === "presence" && !body.visible)) location.replace("/");
    throw Object.assign(new Error(data?.error || "SIA could not complete the request."), { status: data ? res.status : 0 });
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

async function startLogin() {
  let mode = "member", configured = false, sending = false, googleStarted = false;
  const remember = byId("remember-device");
  remember.checked = false;
  function showGoogle() {
    const panel = byId("google-panel");
    panel.hidden = !configured || mode === "owner";
    if (panel.hidden || googleStarted) return;
    googleStarted = true;
    startGoogle(async (credential, nonce) => {
      if (sending || mode === "owner") throw new Error("Please try Google sign-in again.");
      sending = true;
      byId("member-submit").disabled = true;
      try {
        await api("google", { credential, nonce, rememberDevice: remember.checked });
        identityChanged();
        location.replace("/member.html");
      } catch (error) {
        sending = false;
        byId("member-submit").disabled = false;
        throw error;
      }
    });
  }
  const nextAccounts = new URLSearchParams(location.search).get("next") === "accounts";
  const username = byId("username");
  const password = byId("member-password");
  const repeat = byId("repeat-password");
  const ownerPassword = byId("login-password");
  function show(target, focus = true) {
    if (sending) return;
    if ((target === "owner") !== (mode === "owner")) remember.checked = false;
    mode = target;
    note();
    const owner = target === "owner";
    const signup = target === "signup";
    password.value = repeat.value = ownerPassword.value = "";
    byId("login-title").textContent = owner ? "Owner sign-in" : signup ? "Create your account" : "Sign in to SIA";
    byId("login-description").textContent = owner ? "Open your workspace and manage members."
      : signup ? "Start a private SIA chat with your own username." : "Continue to your private chats.";
    byId("login-form").hidden = !owner;
    byId("member-form").hidden = document.querySelector(".login-tabs").hidden = owner;
    byId("member-mode").setAttribute("aria-pressed", String(target === "member"));
    byId("signup-mode").setAttribute("aria-pressed", String(signup));
    byId("member-submit").textContent = signup ? "Create account" : "Sign in";
    byId("owner-mode").textContent = owner ? "Back to member sign-in" : "Owner sign-in";
    for (const id of ["repeat-field", "username-help", "password-help", "signup-info"]) byId(id).hidden = !signup;
    repeat.required = signup;
    password.autocomplete = signup ? "new-password" : "current-password";
    showGoogle();
    byId("policy").hidden = owner;
    byId("presence-info").hidden = owner;
    if (focus) (owner ? ownerPassword : username).focus();
  }
  byId("member-mode").onclick = () => show("member");
  byId("signup-mode").onclick = () => show("signup");
  byId("owner-mode").onclick = () => show(mode === "owner" ? "member" : "owner");
  function submit(event) {
    event.preventDefault();
    if (sending) return;
    const owner = mode === "owner";
    const signup = mode === "signup";
    if (signup && password.value !== repeat.value) return note("Your passwords do not match.", true);
    sending = true;
    note("Signing in…");
    busy(owner ? byId("owner-submit") : byId("member-submit"), async () => {
      try {
        if (owner) {
          const res = await fetch("/api/login", { method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: ownerPassword.value, rememberDevice: remember.checked }) });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.ok) throw new Error(data?.error || "Owner sign-in is unavailable. Please retry.");
        } else {
          const body = { username: username.value, password: password.value, rememberDevice: remember.checked };
          if (signup) await api("register", body);
          else await api("sign-in", body);
        }
        identityChanged();
        location.replace(owner ? (nextAccounts ? "/accounts.html" : "/") : "/member.html");
      } finally {
        sending = false;
        password.value = repeat.value = ownerPassword.value = "";
      }
    });
  }
  byId("member-form").onsubmit = byId("login-form").onsubmit = submit;
  show(nextAccounts ? "owner" : "member", false);
  try {
    const info = await api("current");
    if (sending) return;
    if (info.role !== "visitor") return location.replace(info.role === "member" ? "/member.html" : "/");
    configured = info.googleEnabled;
    showGoogle();
    byId("policy").textContent = info.autoApprove ? "Instant member access" : "New accounts need approval";
  } catch {
    byId("policy").textContent = "Member status unavailable";
  }
}

async function startGoogle(signIn) {
  const button = byId("google-button");
  const status = byId("google-progress");
  const retry = byId("google-retry");
  retry.onclick = () => location.reload();
  function problem(error) {
    button.replaceChildren();
    status.textContent = error.message || "Could not start Google sign-in. Please retry.";
    status.classList.add("error");
    retry.hidden = false;
  }
  try {
    const [{ clientId, nonce }] = await Promise.all([api("challenge", {}), new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timer = setTimeout(() => reject(new Error("Google sign-in timed out. Check your connection and retry.")), 15000);
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); reject(new Error("Google sign-in could not load. You can still use your SIA username.")); };
      document.head.append(script);
    })]);
    const googleId = window.google?.accounts?.id;
    if (!googleId) throw new Error("Google sign-in is unavailable in this browser.");
    let used = false;
    googleId.initialize({
      client_id: clientId, nonce, ux_mode: "popup", auto_select: false, button_auto_select: false,
      callback: async response => {
        if (used) return;
        used = true;
        button.replaceChildren();
        status.textContent = "Verifying your Google account…";
        try {
          if (!response?.credential) throw new Error("Google did not return a sign-in. Please try again.");
          await signIn(response.credential, nonce);
        } catch (error) { problem(error); }
      },
    });
    const width = Math.min(400, button.clientWidth || Math.max(200, window.innerWidth - 100));
    googleId.renderButton(button, { type: "standard", theme: "outline", size: "large", text: "continue_with", width });
    status.textContent = "";
  } catch (error) { problem(error); }
}

async function startOwner() {
  let accounts = [];
  let configured = "";
  let refreshed;
  let presenceKnown = false;
  const active = account => account.sessions.filter(item => item.status === "active");
  const online = account => presenceKnown ? active(account).filter(item => item.online) : [];
  function snapshot(shown) {
    const label = byId("snapshot");
    label.classList.toggle("stale", !presenceKnown);
    label.textContent = (presenceKnown ? "" : "Live status unavailable · ") +
      "Showing " + shown + " of " + accounts.length + " members · Last checked " + stamp(refreshed);
  }
  function memberDetails(account) {
    const google = account.provider === "google";
    const fields = el("dl", undefined, "member-profile");
    function field(label, value) {
      const entry = el("div");
      entry.append(el("dt", label), el("dd", value));
      fields.append(entry);
    }
    if (google) {
      field("Google display name", account.name || "Not provided");
      field("Google email", account.email || "Not provided");
      field("Email status", account.googleEmailVerifiedAt ? "Google reported verified at sign-in" : "Unavailable");
    } else {
      field("Username", "@" + account.username);
      field("Sign-in method", "SIA password");
    }
    field("First SIA sign-in", account.firstLogin ? stamp(account.firstLogin) : "Unavailable");
    field("Latest SIA sign-in", stamp(account.lastLogin));
    field("Total SIA sign-ins", String(account.loginCount));
    return fields;
  }
  function actionButton(account, label, action, sessionId) {
    const button = el("button", label, action === "approve" ? "primary" : "danger");
    button.onclick = () => busy(button, async () => {
      const who = account.username ? "@" + account.username : account.email;
      if (!window.confirm(label + " for " + who + " in SIA?")) return;
      await api("admin/manage", { accountId: account.id, action, sessionId });
      await refresh();
      note("Updated SIA access for " + who + ".");
    });
    return button;
  }
  function render() {
    const search = byId("search").value.trim().toLowerCase();
    const filter = byId("filter").value;
    const provider = byId("provider-filter").value;
    byId("total").textContent = accounts.length;
    byId("pending").textContent = accounts.filter(item => item.access === "pending").length;
    byId("active").textContent = accounts.reduce((n, item) => n + active(item).length, 0);
    byId("online").textContent = presenceKnown ? accounts.filter(account => online(account).length).length : "—";
    const list = byId("accounts");
    const expanded = new Set([...list.querySelectorAll("details[open]")].map(node => node.dataset.account));
    list.replaceChildren();
    for (const account of accounts) {
      if (provider !== "all" && account.provider !== provider) continue;
      const handle = account.username ? "@" + account.username : "";
      if (search && ![handle, account.name, account.email].join(" ").toLowerCase().includes(search)) continue;
      const count = active(account).length;
      const live = online(account);
      if (filter === "online" && !live.length) continue;
      if (filter === "active" && !count) continue;
      if (!["all", "active", "online"].includes(filter) && filter !== account.access) continue;
      const card = el("article", undefined, "card");
      const row = el("div", undefined, "row");
      const identity = el("div", undefined, "identity");
      const title = el("h2", handle || account.name || account.email);
      title.append(el("span", account.access, "badge " + account.access));
      if (live.length) title.append(el("span", "Online", "badge online"));
      identity.append(title);
      identity.append(el("div", handle ? "SIA username" : "Google · " + account.email));
      identity.append(el("small", "Last sign-in · " + stamp(account.lastLogin)));
      if (live.length) {
        const labels = [...new Set(live.map(item => item.currentDevice || item.device || "Unknown device"))];
        identity.append(el("small", "Online now · " + labels.join(" · "), "device-label"));
      }
      row.append(identity);
      if (account.access !== "approved") row.append(actionButton(account, "Approve", "approve"));
      if (count) row.append(actionButton(account, "Sign out all", "revokeAll"));
      if (account.access !== "blocked") row.append(actionButton(account, "Block", "block"));
      const history = el("details");
      history.dataset.account = account.id;
      history.open = expanded.has(account.id);
      const google = account.provider === "google";
      const heading = google ? "Google account details" : "SIA account details";
      history.append(el("summary", heading + " · " + count + (count === 1 ? " active session" : " active sessions")));
      history.append(memberDetails(account));
      history.append(el("small", google
        ? "Google handles authentication. SIA cannot view the Google password, inbox or files."
        : "SIA uses a one-way password hash. The original password cannot be displayed."));
      history.append(el("h3", "Recent SIA sign-ins"));
      for (const item of account.sessions) {
        const line = el("div", undefined, "session");
        const text = el("div");
        const status = item.status;
        const here = presenceKnown && item.online && status === "active";
        text.append(el("span", item.device || "Sign-in device unavailable", "device-label"));
        const label = here ? "Online" : status === "active" ? "Signed in" : status;
        text.append(el("span", label, "badge " + (here ? "online" : status)));
        if (here && item.currentDevice && item.currentDevice !== item.device) {
          text.append(el("small", "Currently using " + item.currentDevice));
        }
        text.append(el("small", "Signed in " + stamp(item.startedAt)));
        text.append(el("small", (item.endedAt || status === "expired" ? "Ended " : "Expires ") + stamp(item.endedAt || item.expiresAt)));
        line.append(text);
        if (status === "active") line.append(actionButton(account, "Sign out", "revoke", item.id));
        history.append(line);
      }
      card.append(row, history);
      list.append(card);
    }
    const shown = list.children.length;
    if (!shown) {
      const empty = filter === "online" && !presenceKnown ? "Waiting for a fresh status update."
        : accounts.length ? "No matching accounts." : "No members yet. Share the sign-in link to invite someone. They can choose Create account without Google.";
      list.append(el("p", empty, "card"));
    }
    snapshot(shown);
  }
  async function refresh(reset = false) {
    const requestNumber = ++refreshVersion;
    let data;
    try { data = await api("admin"); }
    catch (error) {
      if (requestNumber === refreshVersion) supportUI.unavailable();
      if (requestNumber === refreshVersion && presenceKnown) {
        presenceKnown = false;
        render();
      }
      throw error;
    }
    if (requestNumber !== refreshVersion) return;
    const unchanged = presenceKnown && JSON.stringify(accounts) === JSON.stringify(data.accounts);
    presenceKnown = true;
    accounts = data.accounts;
    supportUI.queue(data.support, accounts, refresh);
    showSession("owner-session", data.ownerSession);
    byId("auto-approve").setAttribute("aria-checked", String(data.autoApprove));
    byId("auto-approve").textContent = data.autoApprove ? "On" : "Off";
    byId("approval-help").textContent = data.autoApprove
      ? "New SIA members and verified Google users can start chatting immediately. Blocked users stay blocked."
      : "You review new sign-ins. Turning this on also approves everyone waiting. Blocked users stay blocked.";
    refreshed = Date.now();
    if (reset || byId("client-id").value === configured) byId("client-id").value = data.clientId;
    configured = data.clientId;
    byId("setup-state").textContent = configured ? "Configured" : "Set up";
    byId("disable").hidden = !configured;
    if (reset) byId("setup").open = false;
    byId("owner").hidden = false;
    if (unchanged) snapshot(byId("accounts").querySelectorAll("article").length);
    else render();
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
  byId("auto-approve").onclick = event => {
    const button = event.currentTarget;
    const enabled = button.getAttribute("aria-checked") !== "true";
    busy(button, async () => {
      await api("admin/auto-approval", { enabled });
      await refresh();
      note(enabled ? "Automatic approval is on for new members." : "New members will wait for your approval.");
    });
  };
  byId("origin").textContent = location.origin;
  byId("copy-login").onclick = event => busy(event.currentTarget, async () => {
    const link = location.origin + "/login.html";
    try { await navigator.clipboard.writeText(link); note("Sign-in link copied."); }
    catch { note("Share this sign-in link · " + link); }
  });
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
  byId("refresh-support").onclick = byId("refresh").onclick;
  byId("search").oninput = render;
  byId("filter").onchange = render;
  byId("provider-filter").onchange = render;
  const poll = () => {
    if (!document.hidden) refresh(!refreshed).catch(error => { if (!refreshed) failure(error); });
  };
  document.addEventListener("visibilitychange", poll);
  window.addEventListener("online", poll);
  setInterval(poll, 15000);
  await refresh(true);
}

async function startMember() {
  let googleOnly = false;
  const tab = crypto.randomUUID();
  let sequence = 0;
  async function reportPresence(visible) {
    if (googleOnly || !memberSession) return;
    const report = ++sequence;
    try {
      const state = await api("presence", { tab, sequence: report, visible });
      if (report !== sequence || !visible || document.hidden) return;
      if (state.access === "approved" && !byId("waiting").hidden && !locked) await load();
    } catch {
      // The API redirects on session expiry. A transient connection failure
      // should neither discard a draft nor report a successful check-in.
    }
  }
  const drafts = new Map();
  const loaded = new Map();
  let chats = [], selected = "", locked = false, needsRefresh = false;
  const selector = byId("chats");
  const input = byId("message");
  const thread = byId("messages");
  const pointerKey = "sia-member-view";
  function pointer() {
    try {
      const state = JSON.parse(sessionStorage.getItem(pointerKey));
      if (state?.session === memberSession) return state;
    } catch { /* Browsers may disable storage. */ }
    return {};
  }
  function remember(requestId) {
    // No message content, tokens or drafts go into browser storage.
    try { sessionStorage.setItem(pointerKey, JSON.stringify({ session: memberSession, chatId: selected, requestId })); }
    catch { /* The current tab still works without refresh recovery. */ }
  }
  function saveDraft() {
    if (input.value) drafts.set(selected, input.value);
    else drafts.delete(selected);
  }
  function resizeDraft() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 144) + "px";
    byId("count").textContent = input.value.length + " / 4000";
  }
  input.addEventListener("input", resizeDraft);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && !event.shiftKey &&
        (event.ctrlKey || event.metaKey || matchMedia("(pointer:fine)").matches)) {
      event.preventDefault();
      byId("send-form").requestSubmit();
    }
  });
  function listHistory() {
    const query = byId("chat-filter").value.trim().toLocaleLowerCase();
    const results = byId("results");
    results.replaceChildren();
    for (const item of chats.filter(row => row.title.toLocaleLowerCase().includes(query))) {
      const button = el("button", item.title);
      button.type = "button";
      button.setAttribute("aria-current", String(item.id === selected));
      button.onclick = () => {
        byId("history-panel").close();
        switchChat(item.id);
      };
      results.append(button);
    }
    if (!results.children.length) results.append(el("p", query ? "No matching chats." : "Your saved chats will appear here."));
  }
  byId("chat-filter").oninput = listHistory;
  byId("browse").onclick = () => {
    byId("chat-filter").value = "";
    listHistory();
    byId("history-panel").showModal();
  };
  byId("profile").onclick = () => byId("profile-panel").showModal();
  byId("ideas").onclick = () => byId("ideas-panel").showModal();
  document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" &&
        !byId("workspace").hidden && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      byId("browse").click();
    }
  });
  byId("export").onclick = () => {
    const chat = loaded.get(selected);
    if (!chat) return;
    const text = chat.messages.map(m => (m.role === "user" ? "You" : "Sia") +
      " · " + stamp(m.at) + "\n" + m.content).join("\n\n");
    const link = el("a");
    link.href = URL.createObjectURL(new Blob([text], { type:"text/plain;charset=utf-8" }));
    link.download = "Sia-" + new Date().toISOString().slice(0,10) + ".txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  function render(chat) {
    selected = chat?.id || "";
    if (chat) loaded.set(chat.id, chat);
    selector.replaceChildren(new Option("New chat", ""), ...chats.map(item => new Option(item.title, item.id)));
    selector.value = selected;
    byId("delete").disabled = locked || !selected;
    input.value = drafts.get(selected) || "";
    thread.replaceChildren();
    thread.hidden = !chat;
    byId("suggestions").hidden = Boolean(chat);
    byId("export").disabled = locked || !selected;
    if (byId("history-panel").open) listHistory();
    requestAnimationFrame(resizeDraft);
    for (const message of chat?.messages || []) {
      const turn = el("article", undefined, "turn " + message.role);
      turn.append(el("small", (message.role === "user" ? "You" : "SIA") + " · " + stamp(message.at)), document.createTextNode(message.content));
      const copy = el("button", "Copy", "copy-turn");
      copy.type = "button";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(message.content);
          copy.textContent = "Copied";
          setTimeout(() => { copy.textContent = "Copy"; }, 1600);
        } catch { note("Clipboard unavailable. Select the message to copy it.", true); }
      };
      turn.firstChild.append(copy);
      thread.append(turn);
    }
    requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
    remember();
  }
  function changed() {
    try { localStorage.setItem("sia-member-update", crypto.randomUUID()); } catch { /* Optional tab sync. */ }
  }
  function lock(value) {
    locked = value;
    input.disabled = selector.disabled = byId("new-chat").disabled = byId("send").disabled = value;
    byId("export").disabled = byId("delete").disabled = value || !selected;
    byId("voice-launch").disabled = byId("ideas").disabled = byId("browse").disabled = value;
    byId("send-form").setAttribute("aria-busy", String(value));
    if (!value && needsRefresh) {
      needsRefresh = false;
      queueMicrotask(syncTabs);
    }
  }
  async function restore(chatId, requestId) {
    let page;
    const deadline = Date.now() + 90000;
    if (requestId) note("Checking the original reply…");
    do {
      page = await api("history", { chatId, requestId });
      if (page.requestStatus !== "running" || Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 1800));
    } while (true);
    chats = page.chats;
    loaded.clear();
    for (const id of drafts.keys()) if (id && !chats.some(item => item.id === id)) drafts.delete(id);
    if (page.requestStatus === "saved") drafts.delete(chatId);
    render(page.chat);
    if (page.requestStatus === "running") {
      remember(requestId);
      note("SIA is still working on the original message. Refresh to check again.", true);
    } else if (page.requestStatus === "unknown") {
      note("SIA could not confirm a saved reply. Check your chat before sending again.", true);
    } else if (chatId && !page.chat) {
      note("This chat is no longer available.", true);
    } else note();
  }
  async function switchChat(id, refresh = false) {
    if (locked) return;
    if (id !== selected && byId("voice-panel").open) byId("voice-panel").close();
    saveDraft();
    note();
    if (!refresh && (!id || loaded.has(id))) return render(loaded.get(id));
    lock(true);
    try { await restore(id); }
    catch (error) { selector.value = selected; failure(error); }
    finally { lock(false); }
  }
  function syncTabs() {
    if (byId("workspace").hidden) return;
    if (byId("voice-panel").open) byId("voice-panel").close();
    if (locked) needsRefresh = true;
    else switchChat(selected, true);
  }
  async function load() {
    const data = await api("current");
    if (data.role !== "member" || (memberSession && memberSession !== data.sessionId)) return location.replace("/");
    const firstVisit = !memberSession;
    memberSession = data.sessionId;
    googleOnly = data.googleOnly === true;
    if (googleOnly) byId("presence-info").textContent = "Sia saves your chats separately for this account. Chat has no device access.";
    if (firstVisit) checkIn();
    const profile = data.profile;
    showSession("member-session", data.session);
    byId("member-name").textContent = profile.username || profile.name ? "Hi, " + (profile.username || profile.name) : "SIA chat";
    byId("email").textContent = profile.username ? "SIA · @" + profile.username : profile.email;
    byId("close-account").hidden = !profile.username;
    byId("member").hidden = false;
    byId("waiting").hidden = profile.access === "approved";
    if (profile.access !== "approved") return;
    if (!googleOnly) supportUI.member(data.supportActive);
    const state = pointer();
    lock(true);
    try {
      await restore(state.chatId, state.requestId);
      byId("workspace").hidden = false;
      resizeDraft();
    } catch (error) {
      byId("waiting").hidden = false;
      byId("waiting").querySelector("h2").textContent = "Could not load your chats";
      byId("waiting").querySelector("p").textContent = "Your sign-in succeeded. Try loading your saved chats again.";
      byId("recheck").textContent = "Retry";
      throw error;
    } finally { lock(false); }
  }
  byId("recheck").onclick = event => busy(event.currentTarget, load);
  byId("close-form").onsubmit = event => {
    event.preventDefault();
    if (locked || !confirm("Permanently close your SIA account and sign out all sessions?")) return;
    busy(byId("close-confirm"), async () => {
      const field = byId("close-password");
      lock(true);
      try {
        await api("close", { password: field.value });
        identityChanged();
        location.replace("/");
      } finally { field.value = ""; lock(false); }
    });
  };
  selector.onchange = () => switchChat(selector.value);
  byId("new-chat").onclick = () => switchChat("");
  byId("delete").onclick = async () => {
    if (locked || !selected || !confirm("Delete this SIA chat?")) return;
    const chatId = selected;
    lock(true);
    try {
      await api("delete-chat", { chatId });
      drafts.delete(chatId);
      loaded.delete(chatId);
      chats = chats.filter(item => item.id !== chatId);
      render(null);
      changed();
      note("Chat deleted.");
    } catch (error) {
      if (error.status === 404) await restore(chatId).catch(failure);
      else failure(error);
    } finally { lock(false); }
  };
  byId("send-form").onsubmit = async event => {
    event.preventDefault();
    if (byId("voice-panel").open) return;
    if (window.reviewPhoneCommand?.(input.value)) return;
    await sendMessage(input.value);
  };
  async function sendMessage(message, spoken = false) {
    if (locked || !message.trim()) return;
    const chatId = selected;
    const requestId = crypto.randomUUID();
    saveDraft();
    remember(requestId);
    lock(true);
    note("SIA is replying…");
    try {
      const { chat } = await api("chat", {
        message, chatId, requestId,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        expectedMessageCount: loaded.get(chatId)?.messages.length || 0,
      });
      if (!spoken) drafts.delete(chatId);
      chats = [{ id: chat.id, title: chat.title }, ...chats.filter(item => item.id !== chat.id)];
      render(chat);
      changed();
      note();
      return chat.messages.at(-1).content;
    } catch (error) {
      if (!error.status || [502, 504].includes(error.status)) {
        await restore(chatId, requestId).catch(failure);
      } else {
        remember();
        if (error.status === 404 || error.status === 409) await restore(chatId).catch(failure);
        failure(error);
      }
    } finally {
      lock(false);
      if (!spoken) input.focus();
    }
  }
  if (window.setupVoiceChat) {
    window.setupVoiceChat(text => sendMessage(text, true));
  } else {
    byId("voice-launch").hidden = true;
  }
  window.addEventListener("storage", event => { if (event.key === "sia-member-update") syncTabs(); });
  const checkIn = () => { if (!document.hidden) reportPresence(true); };
  document.addEventListener("visibilitychange", () => reportPresence(!document.hidden));
  window.addEventListener("pagehide", () => reportPresence(false));
  window.addEventListener("online", checkIn);
  setInterval(checkIn, 20000);
  await load();
}

const start = { login: startLogin, member: startMember, owner: startOwner };
start[view]().catch(failure);
