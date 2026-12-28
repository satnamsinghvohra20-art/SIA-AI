const test = require("node:test");
const assert = require("node:assert/strict");
const { downloadTextFile } = require("../client/fileDownload");

test("text download creates and clicks a sanitized filename with the exact response body", async () => {
  const events = [];
  const link = {
    click() { events.push("clicked"); },
    remove() { events.push("removed"); },
  };
  const result = downloadTextFile("../SIA:answer.md", "# Answer\n\nExact generated text", "text/markdown;charset=utf-8", {
    BlobType: Blob,
    document: {
      body: { appendChild(node) { assert.equal(node, link); events.push("appended"); } },
      createElement(tag) { assert.equal(tag, "a"); return link; },
    },
    urlApi: {
      createObjectURL(blob) { assert.ok(blob instanceof Blob); events.push("created"); return "blob:test"; },
      revokeObjectURL(url) { assert.equal(url, "blob:test"); events.push("revoked"); },
    },
    setTimeoutFn(callback, delay) { assert.equal(delay, 1000); callback(); },
  });
  assert.equal(result.fileName, ".._SIA_answer.md");
  assert.equal(link.href, "blob:test");
  assert.equal(link.download, result.fileName);
  assert.deepEqual(events, ["created", "appended", "clicked", "removed", "revoked"]);
  assert.equal(await result.blob.text(), "# Answer\n\nExact generated text");
  assert.equal(result.blob.type, "text/markdown;charset=utf-8");
});

test("download filenames are length-limited and never include path separators", () => {
  const link = { click() {}, remove() {} };
  const result = downloadTextFile(`${"a".repeat(90)}.txt`, "x", "text/plain", {
    BlobType: Blob,
    document: { body: { appendChild() {} }, createElement: () => link },
    urlApi: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    setTimeoutFn(callback) { callback(); },
  });
  assert.equal(result.fileName.length, 80);
  assert.doesNotMatch(result.fileName, /[\\/]/);
});
