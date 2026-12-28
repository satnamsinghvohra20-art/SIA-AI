const SCREEN_CAPTURE_FOR_ANALYSIS_ACTION = "capture_screen_for_analysis";
const MAX_SCREEN_CAPTURE_BYTES = 12 * 1024 * 1024;
const PC_DICTATION_ACTION = "transcribe_pcm";
const PC_DICTATION_PREPARE = "prepare_dictation";
// 16 kHz mono, signed 16-bit samples. Allow for Live Voice's silent lead-in.
const MAX_DICTATION_BYTES = 200 * 16000 * 2;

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

module.exports = { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, MAX_SCREEN_CAPTURE_BYTES, PC_DICTATION_ACTION, PC_DICTATION_PREPARE, MAX_DICTATION_BYTES, disconnectPending };
