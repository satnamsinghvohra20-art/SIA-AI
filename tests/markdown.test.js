const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { escapeHtml, formatMarkdown } = require("../client/markdown");

test("markdown renderer escapes raw HTML and event-handler payloads", () => {
  const rendered = formatMarkdown('<img src=x onerror="alert(1)"><script>alert(2)</script>');
  assert.match(rendered, /&lt;img/);
  assert.match(rendered, /&lt;script&gt;/);
  assert.doesNotMatch(rendered, /<(?:img|script)\b[^>]*\bonerror=/i);
});

test("markdown renderer preserves safe formatting, links, and escaped code", () => {
  const rendered = formatMarkdown("**bold** and *italic* [site](https://example.com)\n`<tag>`");
  assert.match(rendered, /<strong>bold<\/strong>/);
  assert.match(rendered, /<em>italic<\/em>/);
  assert.match(rendered, /href="https:\/\/example\.com"/);
  assert.match(rendered, /<code>&lt;tag&gt;<\/code>/);
  assert.equal(escapeHtml(null), "");
});

test("code blocks remain escaped and do not interpret embedded HTML", () => {
  const rendered = formatMarkdown("```html\n<img src=x onerror=alert(1)>\n```");
  assert.match(rendered, /<pre><code>&lt;img src=x onerror=alert\(1\)&gt;<\/code><\/pre>/);
  assert.match(rendered, /download-code-btn[^>]*data-extension="html"/);
  assert.match(rendered, /copy-code-btn[^>]*aria-label="Copy code"/);
  assert.doesNotMatch(rendered, /onclick=/i);
  assert.doesNotMatch(rendered, /<img/);
});

test("code fence languages map to safe download extensions", () => {
  assert.match(formatMarkdown("```python\nprint('hi')\n```"), /data-extension="py"/);
  assert.match(formatMarkdown("```unknown-custom-language\nplain text\n```"), /data-extension="txt"/);
  assert.match(formatMarkdown("```constructor\nplain text\n```"), /data-extension="txt"/);
});

test("markdown links do not accept script schemes", () => {
  const rendered = formatMarkdown("[click](javascript:alert(1))");
  assert.doesNotMatch(rendered, /href=/i);
  assert.match(rendered, /\[click\]/);
});

test("browser script exposes formatter globals before the main app runs", () => {
  const context = {};
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("../client/markdown"), "utf8"), context);
  const rendered = vm.runInContext('formatMarkdown("<b>safe</b>")', context);
  assert.equal(rendered, "&lt;b&gt;safe&lt;/b&gt;");
  assert.equal(typeof context.window.escapeHtml, "function");
});
