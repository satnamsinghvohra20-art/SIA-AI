const HOSTED_ENVIRONMENT_MARKERS = [
  "RAILWAY_SERVICE_ID",
  "RAILWAY_PUBLIC_DOMAIN",
  "RAILWAY_GIT_COMMIT_SHA",
  "RAILWAY_ENVIRONMENT",
  "RAILWAY_ENVIRONMENT_NAME",
  "RAILWAY_PROJECT_ID",
  "RENDER",
  "RENDER_SERVICE_ID",
  "RENDER_EXTERNAL_URL",
];

function isHostedRuntime(env = process.env) {
  return HOSTED_ENVIRONMENT_MARKERS.some((name) => Boolean(String(env[name] || "").trim()));
}

module.exports = { isHostedRuntime, HOSTED_ENVIRONMENT_MARKERS };
