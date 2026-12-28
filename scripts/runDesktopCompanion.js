#!/usr/bin/env node
const { spawn } = require("child_process");
const path = require("path");
const { getSystemCaArgs } = require("./desktopCompanionNodeArgs");

function buildAgentArguments(pairingArgs = [], {
  repoRoot = path.join(__dirname, ".."),
  nodeVersion = process.versions.node,
} = {}) {
  return [
    ...getSystemCaArgs(nodeVersion),
    path.join(repoRoot, "desktop-companion", "agent.js"),
    ...pairingArgs,
  ];
}

function runDesktopCompanion(pairingArgs = process.argv.slice(2), {
  repoRoot = path.join(__dirname, ".."),
  spawnProcess = spawn,
  nodePath = process.execPath,
  nodeVersion = process.versions.node,
} = {}) {
  if (pairingArgs.length < 3) {
    throw new Error("Usage: node scripts/runDesktopCompanion.js <SIA_URL> <SESSION_ID> <ONE_TIME_PAIR_TOKEN> [OWNER_ID]");
  }
  return spawnProcess(nodePath, buildAgentArguments(pairingArgs, { repoRoot, nodeVersion }), {
    cwd: repoRoot,
    stdio: "inherit",
    windowsHide: false,
  });
}

if (require.main === module) {
  try {
    const child = runDesktopCompanion();
    child.once("error", (error) => {
      console.error("Could not start the SIA Desktop Companion:", error.message);
      process.exitCode = 1;
    });
    child.once("exit", (code, signal) => {
      process.exitCode = Number.isInteger(code) ? code : signal ? 1 : 0;
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = { buildAgentArguments, runDesktopCompanion };
