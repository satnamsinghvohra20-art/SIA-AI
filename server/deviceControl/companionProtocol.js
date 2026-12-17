const SCREEN_CAPTURE_FOR_ANALYSIS_ACTION = "capture_screen_for_analysis";
const MAX_SCREEN_CAPTURE_BYTES = 12 * 1024 * 1024;

// A lost acknowledgement is not evidence that a side effect failed.
// Settle only that connection's commands and never replay them on reconnect.
function disconnectPending(pending, socket, companion) {
  for (const [id, waiter] of pending) {
    if (waiter.socket !== socket) continue;
    clearTimeout(waiter.timer);
    pending.delete(id);
    waiter.reject(new Error(companion + " disconnected before confirming the action. Check the result before retrying."));
  }
}

module.exports = { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, MAX_SCREEN_CAPTURE_BYTES, disconnectPending };
