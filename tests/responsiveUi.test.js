const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "../client/style.css"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../client/index.html"), "utf8");

test("catalog and knowledge dialogs have fixed overlay and scrollable modal styles", () => {
  assert.match(css, /\.models-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s);
  assert.match(css, /\.models-modal\s*\{[^}]*max-height:[^;]+;[^}]*overflow:\s*auto;/s);
  assert.match(css, /\.models-grid\s*\{[^}]*display:\s*grid;/s);
  assert.match(html, /class="models-overlay" id="models-overlay"/);
  assert.match(html, /class="models-overlay" id="knowledge-overlay"/);
});

test("small screens keep navigation scrollable and composer controls within the viewport", () => {
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.header-actions\s*\{[^}]*overflow-x:\s*auto;/);
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?#message-input\s*\{[^}]*min-height:\s*42px;/);
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.knowledge-content-grid\s*\{[^}]*grid-template-columns:\s*1fr;/);
  assert.match(html, /style\.css\?v=2\.6\.9/);
});
