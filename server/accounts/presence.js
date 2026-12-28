"use strict";

const ONLINE_MS = 60_000;
const MAX_TABS = 24;

// Keep only a coarse, allowlisted display label. Browser headers are hints,
// never proof of identity or authorization. Do not retain the raw header.
function deviceLabel(value = "") {
  const ua = value.slice(0, 1024);
  const platform = [
    [/iPad|Macintosh.*Mobile\//i, "iPad"],
    [/iPhone|iPod/i, "iPhone"],
    [/Android.*Mobile/i, "Android phone"],
    [/Android/i, "Android"],
    [/Windows NT/i, "Windows"],
    [/CrOS/i, "ChromeOS"],
    [/Macintosh|Mac OS X/i, "macOS"],
    [/Linux/i, "Linux"],
  ].find(([match]) => match.test(ua))?.[1];
  const browser = [
    [/Edg(?:e|A|iOS)?\//i, "Edge"],
    [/SamsungBrowser\//i, "Samsung Internet"],
    [/OPR\/|OPiOS\/|Opera\//i, "Opera"],
    [/(?:Firefox|FxiOS)\//i, "Firefox"],
    [/\bwv\)/i, "In-app browser"],
    [/(?:Chrome|CriOS|Chromium|HeadlessChrome)\//i, "Chrome"],
    [/Version\/.*Safari\//i, "Safari"],
  ].find(([match]) => match.test(ua))?.[1];
  return browser && platform ? browser + " on " + platform : browser || platform || null;
}

// Presence is short-lived and local to this server. Keep separate tabs so
// hiding one tab cannot hide a second visible tab in the same login session.
function createPresence(clock = Date.now) {
  const sessions = new Map();
  function record(sessionId, { tab, sequence, visible }, device) {
    let tabs = sessions.get(sessionId);
    if (!tabs) {
      tabs = new Map();
      sessions.set(sessionId, tabs);
    }
    const now = clock();
    const previous = tabs.get(tab);
    if (previous && previous.until > now && previous.sequence >= sequence) return;
    tabs.delete(tab);
    // Keep a short-lived hidden entry so delayed visible reports cannot
    // resurrect a tab that already closed.
    if (tabs.size >= MAX_TABS) tabs.delete(tabs.keys().next().value);
    tabs.set(tab, { sequence, visible, device, until: now + ONLINE_MS });
  }

  function current(sessionId) {
    const tabs = sessions.get(sessionId);
    if (!tabs) return null;
    const now = clock();
    let latest = null;
    for (const [key, tab] of tabs) {
      if (tab.until <= now) tabs.delete(key);
      else if (tab.visible) latest = tab;
    }
    if (!tabs.size) sessions.delete(sessionId);
    return latest && { device: latest.device };
  }

  function sweep() {
    for (const id of sessions.keys()) current(id);
  }

  return { record, current, sweep };
}

module.exports = { createPresence, deviceLabel, ONLINE_MS };
