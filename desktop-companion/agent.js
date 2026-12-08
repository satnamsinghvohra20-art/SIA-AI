#!/usr/bin/env node
const WebSocket = require("ws");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const [origin, sessionId, pairToken] = process.argv.slice(2);
if (!origin || !sessionId || !pairToken) {
  console.error("Usage: node desktop-companion/agent.js <SIA_URL> <SESSION_ID> <ONE_TIME_PAIR_TOKEN>"); process.exit(2);
}
const wsUrl = new URL("/ws/desktop", origin.replace(/^http/, "ws"));
wsUrl.searchParams.set("sessionId", sessionId); wsUrl.searchParams.set("pairToken", pairToken);
const allowed = new Set(["open_app", "open_url", "search_web", "close_app", "set_volume", "take_screenshot", "get_system_info", "media_control", "window_control", "clipboard_control", "set_brightness", "lock_workstation", "list_running_apps", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen", "read_file", "list_dir"]);
const ws = new WebSocket(wsUrl);
ws.on("open", () => console.log("SIA Desktop Companion connected. Keep this window running."));
ws.on("message", async (raw) => {
  let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (!msg.id) return;
  try {
    if (!allowed.has(msg.action) || !ACTIONS[msg.action]) throw new Error("This desktop action is not supported by the local companion.");
    const result = await ACTIONS[msg.action].handler(msg.params || {}, {});
    if (result?.success === false || result?.ok === false || result?.error) throw new Error(result.error || "The local action failed.");
    ws.send(JSON.stringify({ id: msg.id, ok: true, result }));
  } catch (error) { ws.send(JSON.stringify({ id: msg.id, ok: false, error: error.message })); }
});
ws.on("error", (error) => console.error("SIA desktop connection error:", error.message));
ws.on("close", () => { console.error("SIA desktop companion disconnected."); process.exit(1); });
