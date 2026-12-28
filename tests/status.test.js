const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

test("local status explains that a missing daemon does not mean hosted SIA is offline", () => {
  const statusFile = path.join(os.tmpdir(), `sia-status-missing-${process.pid}-${Date.now()}.json`);
  const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "status.js")], {
    encoding: "utf8",
    env: { ...process.env, SIA_STATUS_FILE: statusFile },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Local SIA 24\/7 supervisor is not running/);
  assert.match(result.stdout, /does not check a hosted SIA deployment/);
  assert.match(result.stdout, /npm run daemon/);
});
