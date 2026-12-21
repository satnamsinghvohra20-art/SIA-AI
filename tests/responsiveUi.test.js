const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "../client/style.css"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../client/index.html"), "utf8");
const appSource = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
const serverSource = fs.readFileSync(path.join(__dirname, "../server/index.js"), "utf8");

test("catalog and knowledge dialogs have fixed overlay and scrollable modal styles", () => {
  assert.match(css, /\.models-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s);
  assert.match(css, /\.models-modal\s*\{[^}]*max-height:[^;]+;[^}]*overflow:\s*auto;/s);
  assert.match(css, /\.models-grid\s*\{[^}]*display:\s*grid;/s);
  assert.match(html, /class="models-overlay" id="models-overlay"/);
  assert.match(html, /class="models-overlay" id="knowledge-overlay"/);
});

test("Device Control keeps its result log reachable when the panel exceeds the viewport", () => {
  assert.match(css, /\.device-panel\s*\{[^}]*max-height:\s*80vh;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);
  assert.match(html, /id="device-log" class="device-log"/);
});

test("small screens keep navigation scrollable and composer controls within the viewport", () => {
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.header-actions\s*\{[^}]*overflow-x:\s*auto;/);
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?#message-input\s*\{[^}]*min-height:\s*42px;/);
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.knowledge-content-grid\s*\{[^}]*grid-template-columns:\s*1fr;/);
  assert.match(html, /style\.css\?v=2\.6\.20/);
});

test("server dashboard starts without invented telemetry and names its scope", () => {
  assert.doesNotMatch(html, /12 MB|512 AGENTS|&lt; 15ms|SIA OMNI-CORE:/);
  assert.match(html, /SIA SERVER:/);
  assert.match(html, /SERVER RSS:/);
  assert.match(html, /SERVER CPU:/);
  assert.match(html, /API RTT:/);
  assert.doesNotMatch(html, /SIA PING:/);
  assert.match(serverSource, /process\.memoryUsage\(\)\.rss/);
  assert.match(serverSource, /getServerCpuTelemetry\(\)/);
  assert.match(appSource, /Number\.isFinite\(data\.processMemoryMB\)/);
  assert.match(appSource, /data\.serverCpuPercent/);
  assert.match(appSource, /data\.catalogAvailable === true/);
  assert.match(appSource, /data\.liveTotal/);
  assert.match(html, /app\.js\?v=2\.7\.68/);
  assert.ok(html.indexOf("fileDownload.js?v=1.0.0") < html.indexOf("app.js?v=2.7.68"));
});

test("file picker exposes the tabular formats the server can parse", () => {
  assert.match(html, /accept="[^"]*\.csv,[^"]*\.tsv/);
  assert.match(html, /Attach Image, PDF, CSV\/TSV, Excel, or Code File/);
});
