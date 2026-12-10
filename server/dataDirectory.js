const path = require("path");

function resolveDataDirectory(env = process.env, cwd = process.cwd()) {
  const configured = env.SIA_DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH;
  return path.resolve(cwd, configured || path.join(__dirname, "..", "..", "data"));
}

function isWithinDirectory(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function getPersistenceStatus(env = process.env, cwd = process.cwd()) {
  const railwayMount = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (railwayMount) {
    const resolvedMount = path.resolve(cwd, railwayMount);
    const resolvedData = resolveDataDirectory(env, cwd);
    return isWithinDirectory(resolvedData, resolvedMount) ? "configured" : "not_configured";
  }

  if (env.RAILWAY_SERVICE_ID) return "not_configured";
  return "unknown";
}

module.exports = { resolveDataDirectory, getPersistenceStatus };
