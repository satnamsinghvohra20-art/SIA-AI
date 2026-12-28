const mobileBridge = require("../mobileBridge");
const mobile = require("./mobile");
const { tapLabel } = require("./mobileUiHelpers");
const system = require("./system");
const { isHostedRuntime } = require("../runtimeEnvironment");
const { logStructuredEvent } = require("../../structuredLogger");

/**
 * CALLS HANDLER
 * -------------
 * Dials phone numbers across mobile companion or host PC dialer (Phone Link / Skype / default dialer).
 */

async function placeCall({ to }, context = {}) {
  if (!to) throw new Error("to is required");
  const number = String(to).trim().replace(/[ ().-]/g, "");
  if (!/^\+?\d{3,15}$/.test(number)) throw new Error("Use a phone number with an optional leading country code.");

  // 1. If companion phone is paired, dial on phone
  if (context.sessionId && mobileBridge.isDeviceConnected(context.sessionId)) {
    try {
      await mobile.openUrl({ url: "tel:" + number }, context);
    } catch {
      logStructuredEvent("device.call", { action: "open_dialer", status: "failed", code: "PHONE_DIALER_UNAVAILABLE" });
      return localDialer(number);
    }
    // If the phone loses its connection after a tap, do not dial a second time.
    try {
      await tapLabel(context, ["Call"], { attempts: 6, intervalMs: 700, exact: true });
    } catch {
      throw new Error("SIA could not verify the Call button action. Check the phone before trying again.");
    }
    return { to: number, method: "companion_phone_dialer", verified: false,
      note: "The phone accepted the Call tap. SIA cannot verify whether the call connected." };
  }

  return localDialer(number);
}

async function localDialer(number) {
  if (isHostedRuntime()) throw new Error("No available phone dialer. Connect the Android companion to this SIA session.");
  await system.openDialer(number);
  return { to: number, method: "host_system_dialer", verified: false,
    note: "SIA requested the local dialer. Check the dialer to complete the call." };
}

module.exports = { placeCall };
