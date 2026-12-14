const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "browser-companion");

function loadManifest(browser) {
  const folder = path.join(root, browser);
  const manifestPath = path.join(folder, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const referencedFiles = [
    manifest.background?.service_worker,
    ...(manifest.background?.scripts || []),
    manifest.action?.default_popup,
    ...(manifest.content_scripts || []).flatMap((script) => script.js || []),
  ].filter(Boolean);

  for (const file of referencedFiles) {
    assert.ok(fs.existsSync(path.join(folder, file)), `${browser} package is missing ${file}`);
  }
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.content_scripts?.length, `${browser} package should include SIA and WhatsApp scripts`);
  return { folder, manifest };
}

test("Chromium companion manifest points only to files present in its package", () => {
  const { folder, manifest } = loadManifest("edge");
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(manifest.host_permissions.includes("https://web.whatsapp.com/*"));
  assert.ok(!fs.readFileSync(path.join(folder, "popup.js"), "utf8").includes("Open SIA in Edge"));
  const pairingScript = fs.readFileSync(path.join(folder, "sia-content.js"), "utf8");
  assert.match(pairingScript, /scheduleRetry\(\)/);
  assert.match(pairingScript, /retryDelay = Math\.min\(retryDelay \* 2, 30_000\)/);
  assert.match(pairingScript, /message\.type === "SIA_REPAIR"/);
});

test("Firefox companion is self-contained and uses Firefox Manifest V3 background scripts", () => {
  const { folder, manifest } = loadManifest("firefox");
  assert.deepEqual(manifest.background.scripts, ["background.js"]);
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "128.0");

  for (const filename of fs.readdirSync(folder).filter((name) => name.endsWith(".js"))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(folder, filename), "utf8")), filename);
  }
  const pairingScript = fs.readFileSync(path.join(folder, "sia-content.js"), "utf8");
  assert.match(pairingScript, /scheduleRetry\(\)/);
  assert.match(pairingScript, /retryDelay = Math\.min\(retryDelay \* 2, 30_000\)/);
});
