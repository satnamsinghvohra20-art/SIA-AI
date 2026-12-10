const { spawn } = require("child_process");
const path = require("path");

function launchDesktopCompanion({ repoRoot = path.join(__dirname, ".."), spawnProcess = spawn, nodePath = process.execPath } = {}) {
  const agentPath = path.join(repoRoot, "desktop-companion", "agent.js");
  const child = spawnProcess(nodePath, ["--use-system-ca", agentPath], {
    cwd: repoRoot,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return child;
}

if (require.main === module) {
  try {
    launchDesktopCompanion();
  } catch (error) {
    console.error("Could not start the SIA Desktop Companion:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { launchDesktopCompanion };
