const fs = require("node:fs");

// A Windows reader can briefly hold a sharing lock on the previous file.
// Retry only the rename. Replaying the chat write would append another turn.
// The write sites are synchronous, so cap total backoff at 28 ms on Windows.
function replaceMemoryFile(temp, destination, { platform = process.platform, rename = fs.renameSync, wait = pause } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return rename(temp, destination);
    } catch (error) {
      if (platform !== "win32" || attempt >= 3 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      wait(4 * (2 ** attempt));
    }
  }
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = { replaceMemoryFile };
