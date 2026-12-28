const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { getPersistenceStatus, resolveDataDirectory } = require("../server/dataDirectory");

test("all SIA memory stores resolve the same persistent data directory", () => {
  const cwd = path.resolve("/srv/sia");
  assert.equal(resolveDataDirectory({ SIA_DATA_DIR: "./runtime-data" }, cwd), path.join(cwd, "runtime-data"));
  assert.equal(resolveDataDirectory({ RAILWAY_VOLUME_MOUNT_PATH: "/data" }, cwd), path.resolve("/data"));
});

test("persistence status only confirms Railway storage when SIA data is inside its mounted volume", () => {
  const env = { RAILWAY_SERVICE_ID: "test-service", RAILWAY_VOLUME_MOUNT_PATH: "/data" };
  assert.equal(getPersistenceStatus(env, "/app"), "configured");
  assert.equal(getPersistenceStatus({ ...env, SIA_DATA_DIR: "/data/sia" }, "/app"), "configured");
  assert.equal(getPersistenceStatus({ ...env, SIA_DATA_DIR: "/app/data" }, "/app"), "not_configured");
  assert.equal(getPersistenceStatus({ RAILWAY_SERVICE_ID: "test-service" }, "/app"), "not_configured");
  assert.equal(getPersistenceStatus({ SIA_DATA_DIR: "/mnt/data" }, "/app"), "unknown");
});
