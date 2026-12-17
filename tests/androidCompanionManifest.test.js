const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const manifestPath = path.join(__dirname, "../android-companion/app/src/main/AndroidManifest.xml");
const manifest = fs.readFileSync(manifestPath, "utf8");

test("Android companion declares its special-use foreground service subtype", () => {
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_SPECIAL_USE/);
  assert.match(manifest, /android:name="\.CompanionService"[\s\S]*?android:foregroundServiceType="specialUse"/);
  assert.match(manifest, /android\.app\.PROPERTY_SPECIAL_USE_FGS_SUBTYPE/);
  assert.match(manifest, /explicitly paired SIA phone companion connection/);
});
