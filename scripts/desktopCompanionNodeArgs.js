function supportsSystemCa(nodeVersion = process.versions.node) {
  const [major, minor] = String(nodeVersion).replace(/^v/, "").split(".").map(Number);
  return Number.isInteger(major) && Number.isInteger(minor)
    && (major > 23 || (major === 23 && minor >= 8) || (major === 22 && minor >= 15));
}

function getSystemCaArgs(nodeVersion = process.versions.node) {
  return supportsSystemCa(nodeVersion) ? ["--use-system-ca"] : [];
}

module.exports = { supportsSystemCa, getSystemCaArgs };
