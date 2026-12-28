const { randomUUID } = require("crypto");
const { ACTIONS } = require("./actionRegistry");
const desktopBridge = require("./desktopBridge");
const browserBridge = require("./browserBridge");
const { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, MAX_SCREEN_CAPTURE_BYTES } = require("./companionProtocol");
const { isHostedRuntime } = require("./runtimeEnvironment");

// A hosted SIA process runs inside a container, not on the owner's computer.
// Browser and Android companions have their own session-bound bridges; direct
// OS actions must not quietly run against (or report success for) the server.
const HOSTED_DEVICE_ACTIONS = new Set([
  "close_app", "set_volume", "adjust_volume", "take_screenshot", "get_system_info", "system_power",
  "media_control", "window_control", "clipboard_control", "set_brightness",
  "lock_workstation", "list_running_apps", "add_to_cart", "submit_order", "run_command", "run_script",
  "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen",
  "ground_ui_element", "verify_action_result",
  "list_dir", "read_file", "create_folder", "write_file", "move_file", "delete_file",
]);
const BROWSER_COMPANION_ACTIONS = new Set([
  "add_to_cart", "submit_order", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen",
]);
const TARGETABLE_UI_ACTIONS = new Set(["ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen"]);
const EXTERNAL_ACTION_BUTTON = /^(?:send|reply|submit|post|publish|share|place\s+(?:your\s+)?order|checkout|check\s+out|pay|buy\s+now|order\s+now|complete\s+purchase|confirm(?:\s+order)?|delete|remove|transfer|call|dial|invite|follow|subscribe|unsubscribe|book|reserve|approve|save\s+changes)(?:\b|$)/i;

function requiresOwnerApproval(name, action, params) {
  if (action.risk === "risky") return true;
  if (name === "window_control" && String(params?.action || "").trim().toLowerCase() === "close") return true;
  if (name === "ui_press_key") {
    const baseKey = String(params?.key || "").trim().toLowerCase().split("+").at(-1);
    if (baseKey === "enter" || baseKey === "return") return true;
  }
  if (name === "ui_click") {
    const label = String(params?.buttonText || "").trim();
    if (EXTERNAL_ACTION_BUTTON.test(label)) return true;
  }
  // A coordinate-only phone tap is impossible to review meaningfully. Require
  // approval unless the model supplies the visible label, and always require
  // approval for labels that can send, publish, delete, purchase, or contact.
  if (name === "mobile_tap") {
    const label = String(params?.buttonText || "").trim();
    if (!label || EXTERNAL_ACTION_BUTTON.test(label)) return true;
  }
  return false;
}

// A successful transport only means the companion replied. Require the
// action's own result before reporting success or continuing a compound task.
function companionResult(name, result) {
  if (result == null || result === false || result.ok === false || result.success === false || result.error) {
    const error = typeof result?.error === "string" && result.error
      ? result.error : `The companion did not confirm the ${name.replace(/_/g, " ")} action.`;
    return { ok: false, error, result };
  }
  if (name === "take_screenshot" && (typeof result.screenshot !== "string" || !result.screenshot.trim())) {
    return { ok: false, error: "SIA could not verify the screenshot. The PC did not return a saved file path.", result };
  }
  return { ok: true, result };
}

function confirmationResponse(name, params) {
  return {
    ok: false,
    needsConfirmation: true,
    confirmationId: randomUUID(),
    action: name,
    params,
    note: `"${name}" needs your approval before it runs.`,
  };
}

/**
 * Execute only registered device actions. Actions with external or destructive
 * effects always pause for a session-bound approval before their handler runs.
 */
async function executeAction(name, params, { confirmed = false, sessionId = null, ownerId = null, browserReview = null, requireApproval = false } = {}) {
  if (name === "ui_click" && /^add\s+(?:to\s+)?(?:the\s+)?(?:cart|basket|bag|shopping bag)$/i.test(String(params?.buttonText || "").trim())) {
    return { ok: false, error: "Use add_to_cart after inspecting the product page." };
  }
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

  const approvalRequired = requireApproval || requiresOwnerApproval(name, action, params || {});
  if (approvalRequired && !confirmed) return confirmationResponse(name, params);

  // Generic UI actions can address either the active browser tab or the PC.
  // Keep the model's routing hint out of the companion payload: older
  // companions do not know this parameter, and the server must enforce it.
  const requestedTarget = TARGETABLE_UI_ACTIONS.has(name) ? params?.target : undefined;
  if (requestedTarget && !["browser", "desktop"].includes(requestedTarget)) {
    return { ok: false, error: "Unknown UI target. Choose browser or desktop." };
  }
  const actionParams = params && typeof params === "object" && !Array.isArray(params)
    ? { ...params }
    : {};
  if (TARGETABLE_UI_ACTIONS.has(name)) delete actionParams.target;

  // Hosted screen-reading must capture on the owner's PC, then run vision
  // inference with the hosted provider configuration. The desktop companion
  // never needs an AI credential, and Railway never tries to screenshot its
  // own container.
  if (isHostedRuntime() && ["read_whatsapp_messages", "read_screen_messages", "read_screen_text"].includes(name)) {
    if (!desktopBridge.isConnected(sessionId, ownerId) && !await desktopBridge.waitForReconnect(sessionId, ownerId)) {
      return { ok: false, error: "Screen reading needs the local SIA Desktop Companion connected to this account. Pair this PC, then try again." };
    }
    try {
      const capture = await desktopBridge.sendCommand(
        sessionId,
        SCREEN_CAPTURE_FOR_ANALYSIS_ACTION,
        { targetApp: name === "read_screen_text" ? "" : params?.targetApp || "whatsapp" },
        ownerId,
      );
      if (capture?.mimeType !== "image/png" || typeof capture.imageBase64 !== "string") {
        throw new Error("The desktop companion returned no readable screenshot image.");
      }
      const maxEncodedLength = Math.ceil(MAX_SCREEN_CAPTURE_BYTES / 3) * 4;
      if (capture.imageBase64.length > maxEncodedLength || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(capture.imageBase64)) {
        throw new Error("The desktop companion returned an invalid or oversized screenshot image.");
      }
      const imageBuffer = Buffer.from(capture.imageBase64, "base64");
      if (!imageBuffer.length || imageBuffer.length > MAX_SCREEN_CAPTURE_BYTES) {
        throw new Error("The desktop companion returned an empty or oversized screenshot image.");
      }
      const result = await action.handler(params || {}, {
        imageBuffer,
        activeWindows: String(capture.activeWindows || ""),
      });
      if (result && (result.ok === false || result.success === false || result.error)) {
        return { ok: false, error: result.error || `The ${name.replace(/_/g, " ")} action did not complete successfully.`, result };
      }
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const previousPage = browserReview?.page;
  if (browserReview) delete browserReview.page;
  if (name === "add_to_cart" && browserReview?.usedBrowser && !browserBridge.isConnected(sessionId)) {
    return { ok: false, error: "The inspected browser disconnected. Read the product page again before adding anything." };
  }
  const browserConnected = browserBridge.isConnected(sessionId);
  if (requestedTarget === "browser" && !browserConnected) {
    return { ok: false, error: "SIA's browser companion is not connected to this chat. Open SIA in the browser tab you want to control, enable SIA Companion, and try again." };
  }
  if (BROWSER_COMPANION_ACTIONS.has(name)
    && (requestedTarget === "browser" || (requestedTarget !== "desktop" && browserConnected))) {
    try {
      const browserParams = { ...actionParams };
      delete browserParams._ownerApproved;
      delete browserParams._cartReview;
      if (name === "add_to_cart") {
        if (Number(params?.quantity ?? 1) !== 1) return { ok: false, error: "Only one item can be added per verified cart action." };
        if (!previousPage?.url || previousPage.sessionId !== sessionId) {
          return { ok: false, error: "Inspect the active product page in this task before adding to cart." };
        }
        if (previousPage.token) {
          browserParams._cartReview = previousPage.token;
        } else {
          // Older companions cannot check inside the click handler. Re-read
          // the active tab and compare its visible content before dispatch.
          const fresh = await browserBridge.sendCommand(sessionId, "SIA_DEVICE_ACTION", { action: "ui_read_screen", params: {} });
          if (fresh?.url !== previousPage.url || JSON.stringify(fresh.visibleElements) !== previousPage.rows) {
            return { ok: false, error: "The active page changed. Review the listing again before adding to cart." };
          }
        }
      }
      if (approvalRequired && confirmed) browserParams._ownerApproved = true;
      const result = await browserBridge.sendCommand(sessionId, "SIA_DEVICE_ACTION", {
        action: name,
        params: browserParams,
      });
      const outcome = companionResult(name, result);
      if (!outcome.ok) return outcome;
      if (name === "ui_read_screen" && browserReview && result?.url && Array.isArray(result.visibleElements)) {
        browserReview.usedBrowser = true;
        const { cartReviewToken, ...screen } = result;
        browserReview.page = { sessionId, url: screen.url, token: cartReviewToken, rows: JSON.stringify(screen.visibleElements) };
        return { ok: true, result: screen };
      }
      return outcome;
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  if (isHostedRuntime() && BROWSER_COMPANION_ACTIONS.has(name) && requestedTarget !== "desktop" && !browserConnected) {
    return { ok: false, error: "SIA's browser companion is not connected to this chat. Open SIA in a browser with the SIA Companion enabled, then retry this browser action." };
  }

  const needsDesktop = isHostedRuntime() && (HOSTED_DEVICE_ACTIONS.has(name) ||
    (BROWSER_COMPANION_ACTIONS.has(name) && !browserConnected));
  const desktopUnavailable = needsDesktop && !desktopBridge.isConnected(sessionId, ownerId)
    && !await desktopBridge.waitForReconnect(sessionId, ownerId);
  if (desktopUnavailable && BROWSER_COMPANION_ACTIONS.has(name) && requestedTarget !== "desktop" && !browserBridge.isConnected(sessionId)) {
    return {
      ok: false,
      error: "SIA's browser companion is not connected to this chat. Open SIA in a browser with the SIA Companion enabled. Desktop actions require the local desktop companion.",
    };
  }

  if (desktopUnavailable && HOSTED_DEVICE_ACTIONS.has(name)) {
    return {
      ok: false,
      error: `I can't perform ${name.replace(/_/g, " ")} on your computer from the hosted SIA server. This action needs a local SIA desktop companion or a local SIA server.`,
    };
  }

  try {
    if (isHostedRuntime() && HOSTED_DEVICE_ACTIONS.has(name)) {
      const result = ownerId
        ? await desktopBridge.sendCommand(sessionId, name, actionParams, ownerId)
        : await desktopBridge.sendCommand(sessionId, name, actionParams);
      return companionResult(name, result);
    }
    const result = await action.handler(actionParams, { sessionId, ownerId });
    if (name === "take_screenshot") return companionResult(name, result);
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

module.exports = { executeAction, requiresOwnerApproval, HOSTED_DEVICE_ACTIONS, BROWSER_COMPANION_ACTIONS, TARGETABLE_UI_ACTIONS };
