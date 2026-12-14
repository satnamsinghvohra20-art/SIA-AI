const { randomUUID } = require("crypto");
const { ACTIONS } = require("./actionRegistry");
const desktopBridge = require("./desktopBridge");
const browserBridge = require("./browserBridge");

// A hosted SIA process runs inside a container, not on the owner's computer.
// Browser and Android companions have their own session-bound bridges; direct
// OS actions must not quietly run against (or report success for) the server.
const HOSTED_DEVICE_ACTIONS = new Set([
  "close_app", "set_volume", "take_screenshot", "get_system_info", "system_power",
  "media_control", "window_control", "clipboard_control", "set_brightness",
  "lock_workstation", "list_running_apps", "add_to_cart", "submit_order", "run_command", "run_script",
  "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen",
  "ground_ui_element", "verify_action_result",
  "list_dir", "read_file", "create_folder", "write_file", "move_file", "delete_file",
]);
const BROWSER_COMPANION_ACTIONS = new Set([
  "add_to_cart", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen",
]);

function isHostedRuntime() {
  return Boolean(process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RENDER);
}

/**
 * Execute only registered device actions. Actions with external or destructive
 * effects always pause for a session-bound approval before their handler runs.
 */
async function executeAction(name, params, { confirmed = false, sessionId = null, ownerId = null } = {}) {
  const action = ACTIONS[name];
  const mcpClient = action ? null : require("../plugins/mcpClient");
  const mcpTool = action ? null : mcpClient.getActiveTool(name);
  if (!action && !mcpTool) return { ok: false, error: `Unknown action "${name}"` };

  if (mcpTool) {
    if (mcpTool.risk !== "safe" && !confirmed) {
      return {
        ok: false,
        needsConfirmation: true,
        confirmationId: randomUUID(),
        action: name,
        params,
        note: `"${name}" needs your approval before it runs.`,
      };
    }
    try {
      const result = await mcpClient.executeTool(name, params || {});
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  if (isHostedRuntime() && BROWSER_COMPANION_ACTIONS.has(name) && browserBridge.isConnected(sessionId)) {
    try {
      const result = await browserBridge.sendCommand(sessionId, "SIA_DEVICE_ACTION", {
        action: name,
        params: params || {},
      });
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  if (isHostedRuntime() && BROWSER_COMPANION_ACTIONS.has(name)
    && !browserBridge.isConnected(sessionId) && !desktopBridge.isConnected(sessionId, ownerId)) {
    return {
      ok: false,
      error: "SIA's browser companion is not connected to this chat. Open SIA in a browser with the SIA Companion enabled. Desktop actions require the local desktop companion.",
    };
  }

  if (isHostedRuntime() && HOSTED_DEVICE_ACTIONS.has(name) && !desktopBridge.isConnected(sessionId, ownerId)) {
    return {
      ok: false,
      error: `I can't perform ${name.replace(/_/g, " ")} on your computer from the hosted SIA server. This action needs a local SIA desktop companion or a local SIA server.`,
    };
  }

  if (action.risk === "risky" && !confirmed) {
    return {
      ok: false,
      needsConfirmation: true,
      confirmationId: randomUUID(),
      action: name,
      params,
      note: `"${name}" needs your approval before it runs.`,
    };
  }

  try {
    if (isHostedRuntime() && HOSTED_DEVICE_ACTIONS.has(name)) {
      if (action.risk === "risky" && !confirmed) {
        return { ok: false, needsConfirmation: true, confirmationId: randomUUID(), action: name, params, note: `"${name}" needs your approval before it runs.` };
      }
      const result = ownerId
        ? await desktopBridge.sendCommand(sessionId, name, params || {}, ownerId)
        : await desktopBridge.sendCommand(sessionId, name, params || {});
      return { ok: true, result };
    }
    const result = await action.handler(params || {}, { sessionId, ownerId });
    if (result && (result.ok === false || result.success === false || result.error)) {
      return {
        ok: false,
        error: result.error || `The ${name.replace(/_/g, " ")} action did not complete successfully.`,
        result,
      };
    }
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { executeAction, HOSTED_DEVICE_ACTIONS, BROWSER_COMPANION_ACTIONS };
