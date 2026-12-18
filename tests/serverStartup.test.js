const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

test("all server launch paths use npm start and its system-CA configuration", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.start, "node --use-system-ca server/index.js");
  assert.equal(pkg.scripts.dev, "node --use-system-ca --watch server/index.js");

  const railway = JSON.parse(fs.readFileSync(path.join(root, "railway.json"), "utf8"));
  assert.equal(railway.deploy.startCommand, "npm start");
  assert.match(fs.readFileSync(path.join(root, "render.yaml"), "utf8"), /startCommand:\s*npm start/);
  assert.equal(fs.readFileSync(path.join(root, "Procfile"), "utf8").trim(), "web: npm start");
  assert.match(fs.readFileSync(path.join(root, "Dockerfile"), "utf8"), /CMD\s+\["npm",\s*"start"\]/);

  const daemon = fs.readFileSync(path.join(root, "scripts/sia247Daemon.js"), "utf8");
  assert.match(daemon, /getSystemCaArgs\(\)/);
});
