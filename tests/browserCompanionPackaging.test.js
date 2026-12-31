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
    "page-actions.js",
  ].filter(Boolean);

  for (const file of referencedFiles) {
    assert.ok(fs.existsSync(path.join(folder, file)), `${browser} package is missing ${file}`);
  }
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.content_scripts?.length, `${browser} package should include SIA and WhatsApp scripts`);
  const html = fs.readFileSync(path.join(folder, manifest.action.default_popup), "utf8");
  for (const id of ["all-status", "allow-all", "remove-all", "site-access", "access-message"]) {
    assert.ok(html.includes('id="' + id + '"'));
  }
  assert.ok(!manifest.content_scripts.some(script => script.matches.some(origin => origin.includes("://*/"))));
  return { folder, manifest };
}

test("Chromium companion manifest points only to files present in its package", () => {
  const { folder, manifest } = loadManifest("edge");
  assert.equal(manifest.version, "1.5.19");
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(manifest.host_permissions.includes("https://web.whatsapp.com/*"));
  assert.ok(manifest.permissions.includes("scripting"));
  assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
  assert.ok(!manifest.host_permissions.some((permission) => /https?:\/\/\*\//.test(permission)), "site access must not be granted by default");
  assert.ok(!fs.readFileSync(path.join(folder, "popup.js"), "utf8").includes("Open SIA in Edge"));
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /Allow this site for SIA/);
  const pairingScript = fs.readFileSync(path.join(folder, "sia-content.js"), "utf8");
  const backgroundScript = fs.readFileSync(path.join(folder, "background.js"), "utf8");
  assert.match(backgroundScript, /api\.permissions\.contains/);
  assert.match(backgroundScript, /SIA_DEVICE_ACTION/);
  assert.match(backgroundScript, /"submit_order"/);
  assert.match(backgroundScript, /SIA_PAGE_ACTION/);
  assert.match(backgroundScript, /result\.version === expectedVersion/);
  assert.doesNotMatch(backgroundScript, /tabs\.reload\(/);
  assert.match(fs.readFileSync(path.join(folder, "whatsapp-content.js"), "utf8"), /respond\(\{ ready, version \}\)/);
  assert.match(backgroundScript, /SIA_RECONNECT/);
  assert.match(backgroundScript, /sendSocketMessage/);
  assert.match(backgroundScript, /whatsapp-content\.js/);
  assert.match(backgroundScript, /SIA_SESSION_STATUS/);
  assert.match(pairingScript, /scheduleRetry\(\)/);
  assert.match(pairingScript, /retryDelay = Math\.min\(retryDelay \* 2, 30_000\)/);
  assert.match(pairingScript, /message\.type === "SIA_REPAIR"/);
  assert.match(pairingScript, /return \{ ok: true, sessionId: pairedSessionId \}/);
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /does not confirm whether SIA is connected/);
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /id="reconnect"/);
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /id="version"/);
  assert.match(fs.readFileSync(path.join(folder, "popup.js"), "utf8"), /SIA_RECONNECT/);
  assert.match(fs.readFileSync(path.join(folder, "popup.js"), "utf8"), /autoReconnect = true/);
  assert.match(fs.readFileSync(path.join(folder, "popup.js"), "utf8"), /getManifest\?\.\(\)\.version/);
});

test("Firefox companion is self-contained and uses Firefox Manifest V3 background scripts", () => {
  const { folder, manifest } = loadManifest("firefox");
  assert.equal(manifest.version, "1.5.19");
  assert.deepEqual(manifest.background.scripts, ["background.js"]);
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "128.0");

  for (const filename of fs.readdirSync(folder).filter((name) => name.endsWith(".js"))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(folder, filename), "utf8")), filename);
  }
  const pairingScript = fs.readFileSync(path.join(folder, "sia-content.js"), "utf8");
  const backgroundScript = fs.readFileSync(path.join(folder, "background.js"), "utf8");
  assert.match(backgroundScript, /api\.permissions\.contains/);
  assert.match(backgroundScript, /SIA_DEVICE_ACTION/);
  assert.match(backgroundScript, /"submit_order"/);
  assert.match(backgroundScript, /SIA_RECONNECT/);
  assert.match(backgroundScript, /SIA_SESSION_STATUS/);
  assert.match(pairingScript, /scheduleRetry\(\)/);
  assert.match(pairingScript, /retryDelay = Math\.min\(retryDelay \* 2, 30_000\)/);
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /does not confirm whether SIA is connected/);
  assert.match(fs.readFileSync(path.join(folder, "popup.html"), "utf8"), /id="version"/);
  assert.match(fs.readFileSync(path.join(folder, "popup.js"), "utf8"), /SIA_RECONNECT/);
  assert.match(fs.readFileSync(path.join(folder, "popup.js"), "utf8"), /getManifest\?\.\(\)\.version/);
});

test("the Firefox manifest bundled with the Chromium package has the current permissions and version", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "edge", "manifest.firefox.json"), "utf8"));
  assert.equal(manifest.version, "1.5.19");
  assert.ok(manifest.permissions.includes("scripting"));
  assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
});
