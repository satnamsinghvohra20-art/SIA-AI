"use strict";

// Loaded before accounts.js on the two signed-in account pages. All actions
// use the same authenticated, same-origin API as the member and owner views.
const supportUI = (() => {
  const topics = { connection: "Connection", "sign-in": "Sign-in", history: "Saved chats", replies: "Chat replies" };
  const statuses = {
    waiting: "Waiting for owner", acknowledged: "Owner acknowledged",
    cancelled: "Ended by member", closed: "Closed by owner",
    expired: "Expired", "signed-out": "Sign-in ended",
  };
  const tips = {
    connection: "If a reply is missing, check your saved chats before resending.",
    "sign-in": "Use the same sign-in method you used to create your account.",
    history: "Check the Previous chats menu and the account shown at the top of this page.",
    replies: "A successful connection check does not verify model availability. Check your saved chat before retrying.",
  };
  function description(item, name) {
    const row = el("div", undefined, "support-entry");
    row.append(el("b", (name ? name + " · " : "") + topics[item.topic]));
    row.append(el("span", statuses[item.status], "badge" + (item.endedAt ? "" : " active")));
    row.append(el("small", "Request #" + item.id.slice(0, 8).toUpperCase(), "support-reference"));
    if (!item.endedAt) row.append(el("small", "Member’s SIA response time at approval · " + item.latencyMs + " ms"));
    row.append(el("small", "Started " + stamp(item.startedAt) + (item.endedAt
      ? " · Ended " + stamp(item.endedAt) : " · Ends by " + stamp(item.expiresAt))));
    if (item.acknowledgedAt) row.append(el("small", "Acknowledged " + stamp(item.acknowledgedAt)));
    return row;
  }

  let previousQueue;
  function unavailable() {
    previousQueue = null;
    byId("support-count").textContent = "—";
    byId("support-queue").replaceChildren(el("p", "Could not check requests. Select Check requests to retry.", "error"));
    byId("support-recent").replaceChildren();
  }

  function queue(data, accounts, refresh) {
    if (!data) return unavailable();
    const names = new Map(accounts.map(row => [row.id, row.username ? "@" + row.username : row.email]));
    const key = JSON.stringify([data, [...data.open, ...data.recent].map(item => names.get(item.accountId))]);
    if (previousQueue === key) return;
    previousQueue = key;
    const total = byId("support-count");
    total.textContent = data.open.length + " open";
    total.classList.toggle("active", data.open.length > 0);
    const rows = data.open.map(item => {
      const row = description(item, names.get(item.accountId));
      const actions = el("div", undefined, "row");
      function add(label, action, style) {
        const button = el("button", label, style);
        button.type = "button";
        button.onclick = () => busy(button, async () => {
          try {
            await api("admin/support", { accountId: item.accountId, id: item.id, action });
            note();
          } finally { await refresh(); }
        });
        actions.append(button);
      }
      if (!item.acknowledgedAt) add("Acknowledge", "acknowledge", "primary");
      add("Close request", "close", "danger");
      row.append(actions);
      return row;
    });
    if (!rows.length) rows.push(el("p", "No open requests."));
    byId("support-queue").replaceChildren(...rows);
    const recent = data.recent.map(item => description(item, names.get(item.accountId)));
    byId("support-recent").replaceChildren(...(recent.length ? recent : [el("p", "No recent requests.")]));
  }

  function member(initiallyActive) {
    const panel = byId("member-support");
    if (!panel.hidden) return;
    panel.hidden = false;
    const badge = byId("support-badge"), message = byId("support-note");
    const review = byId("support-review"), live = byId("support-live");
    const retry = byId("retry-support"), approve = byId("approve-support");
    const end = byId("end-support"), retest = byId("recheck-support");
    let active, previousId = null, sample = null, generation = 0, polling, writing = false;

    function say(text, error = false) {
      message.textContent = text;
      message.classList.toggle("error", error);
    }
    function show(state, latency) {
      const prior = active;
      active = state.history.find(row => !row.endedAt);
      previousId = state.history[0]?.id ?? null;
      const history = state.history.filter(row => row.endedAt).map(row => description(row));
      byId("support-history").replaceChildren(...(history.length ? history : [el("p", "No past requests.")]));
      retry.hidden = true;
      badge.classList.toggle("active", Boolean(active));
      live.hidden = !active;
      review.hidden = true;
      clearTimeout(polling);
      if (active) {
        sample = null;
        badge.textContent = "In progress";
        byId("support-summary").replaceChildren(description(active), el("p", tips[active.topic]));
        say(active.acknowledgedAt ? "The owner acknowledged your request." : "Request received by SIA. Waiting for the owner to acknowledge it.");
        const remaining = Math.max(500, active.expiresAt - state.now);
        polling = setTimeout(check, Math.min(5000, remaining));
        return;
      }
      byId("support-summary").replaceChildren();
      badge.textContent = "Request help";
      if (prior || latency == null) {
        say((statuses[state.history[0]?.status] || "Session ended") + ". A new request needs your approval.");
        retry.textContent = "Prepare another request";
        retry.hidden = false;
        sample = null;
        return;
      }
      sample = latency;
      say("Review what you’ll share. Nothing is sent to the support queue until you approve.");
      byId("support-measurement").textContent = "SIA response time · " + latency + " ms";
      review.hidden = false;
    }
    function problem(error) {
      review.hidden = true;
      sample = null;
      retry.hidden = false;
      retry.textContent = "Check support status";
      say("Could not confirm the latest status. " + error.message + " Check again before retrying.", true);
      if (active) {
        badge.textContent = "Check status";
        byId("support-summary").replaceChildren();
        polling = setTimeout(check, 10000);
      }
    }
    async function check() {
      if (document.hidden || writing || (!panel.open && !active)) return;
      const version = ++generation;
      clearTimeout(polling);
      if (!active) {
        review.hidden = retry.hidden = true;
        say("Checking your SIA connection…");
      }
      try {
        const start = performance.now();
        const state = await api("support");
        if (generation !== version) return;
        const ms = Math.round(performance.now() - start);
        if (ms > 60000) throw new Error("Connection check took too long.");
        show(state, ms);
      } catch (error) { if (generation === version) problem(error); }
    }
    async function submit(ending) {
      if (writing || (ending ? !active : active || sample == null)) return;
      writing = true;
      ++generation;
      clearTimeout(polling);
      approve.disabled = retest.disabled = end.disabled = true;
      say(ending ? "Ending support…" : "Starting support…");
      try {
        const state = ending ? await api("support/end", { id: active.id })
          : await api("support/start", { approved: true, previousId, topic: byId("support-topic").value, latencyMs: sample });
        show(state);
      } catch (error) { problem(error); }
      finally {
        writing = false;
        approve.disabled = retest.disabled = end.disabled = false;
      }
    }
    retest.onclick = retry.onclick = check;
    approve.onclick = () => submit(false);
    end.onclick = () => submit(true);
    panel.ontoggle = () => { if (panel.open) check(); };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    if (initiallyActive || location.hash === "#member-support") panel.open = true;
  }
  return { member, queue, unavailable };
})();
