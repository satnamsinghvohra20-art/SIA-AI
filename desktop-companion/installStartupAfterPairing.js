const path = require("path");
const { spawn } = require("child_process");

function installStartupAfterPairing({ platform = process.platform, spawnProcess = spawn, scriptPath = path.resolve(__dirname, "../scripts/installDesktopCompanionStartup.ps1"), timeoutMs = 30_000 } = {}) {
  if (platform !== "win32") return Promise.resolve(false);

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
      ], { windowsHide: true, stdio: "ignore" });
    } catch (error) {
      reject(error);
      return;
    }

    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Windows did not finish installing the SIA startup shortcut in time."));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(true);
      else reject(new Error(`Windows could not install the SIA startup shortcut (exit ${code ?? "unknown"}).`));
    });
  });
}

module.exports = { installStartupAfterPairing };
