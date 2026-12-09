const test = require("node:test");
const assert = require("node:assert/strict");
const { makePdfDataUrl } = require("./fixtures/pdfFixture");
const {
  processUploadedFile,
  validateProcessedFiles,
  formatMultimodalMessage,
  MAX_IMAGE_SIZE_BYTES,
  MAX_PDF_SIZE_BYTES,
  MAX_DOC_CHARS,
  MAX_FILES_PER_MESSAGE,
} = require("../server/fileHandler");

test("image attachments accept supported base64 data URLs", async () => {
  const file = await processUploadedFile({ name: "sample.png", type: "image/png", dataUrl: "data:image/png;base64,YQ==" });
  assert.equal(file.kind, "image");
  assert.equal(file.mime, "image/png");
  assert.equal(validateProcessedFiles([file]), true);
  assert.equal(formatMultimodalMessage("describe this", [file])[1].image_url.url, file.dataUrl);
});

test("image attachments reject missing data, unsupported MIME, and malformed base64", async () => {
  for (const input of [
    { name: "sample.png", type: "image/png" },
    { name: "sample.svg", type: "image/svg+xml", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
    { name: "sample.png", type: "image/png", dataUrl: "data:image/png;base64,not-base64!" },
  ]) {
    await assert.rejects(processUploadedFile(input), { statusCode: 400 });
  }
});

test("image attachments enforce the 10 MB limit", async () => {
  const encodedLength = Math.ceil((MAX_IMAGE_SIZE_BYTES + 1) / 3) * 4;
  const tooLargeDataUrl = `data:image/jpeg;base64,${"A".repeat(encodedLength)}`;
  await assert.rejects(processUploadedFile({ name: "large.jpg", type: "image/jpeg", dataUrl: tooLargeDataUrl }), /maximum supported size is 10 MB/);
});

test("document uploads truncate text before parsing or model context creation", async () => {
  const file = await processUploadedFile({ name: "notes.txt", type: "text/plain", textContent: "x".repeat(MAX_DOC_CHARS + 10) });
  assert.equal(file.rawText.length, MAX_DOC_CHARS);
  assert.equal(validateProcessedFiles([file]), true);
});

test("chat attachments reject forged, unsupported, and excessive file payloads", () => {
  assert.throws(() => validateProcessedFiles([{ kind: "image", name: "bad.png", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }]), /Unsupported or malformed image/);
  assert.throws(() => validateProcessedFiles([{ kind: "document", name: "huge.txt", rawText: "x".repeat(MAX_DOC_CHARS + 1) }]), /invalid or oversized text/);
  assert.throws(() => validateProcessedFiles(Array.from({ length: MAX_FILES_PER_MESSAGE + 1 }, (_, i) => ({ kind: "unsupported", name: `${i}.bin` }))), /no more than/);
});

test("PDF uploads extract selectable text and keep it within the model context limit", async () => {
  const file = await processUploadedFile({
    name: "notes.pdf",
    type: "application/pdf",
    dataUrl: makePdfDataUrl("SIA PDF extraction works"),
  });
  assert.equal(file.kind, "document");
  assert.match(file.rawText, /SIA PDF extraction works/);
  assert.match(file.preview, /1 pages/);
  assert.equal(validateProcessedFiles([file]), true);
});

test("PDF uploads reject malformed, oversized, and textless scanned documents with clear errors", async () => {
  await assert.rejects(processUploadedFile({ name: "bad.pdf", type: "application/pdf", dataUrl: "data:application/pdf;base64,AAAA" }), /not a valid PDF/);
  const encodedLength = Math.ceil((MAX_PDF_SIZE_BYTES + 1) / 3) * 4;
  const oversized = `data:application/pdf;base64,${"A".repeat(encodedLength)}`;
  await assert.rejects(processUploadedFile({ name: "large.pdf", type: "application/pdf", dataUrl: oversized }), /maximum supported size is 10 MB/);
  await assert.rejects(processUploadedFile({ name: "scan.pdf", type: "application/pdf", dataUrl: makePdfDataUrl("") }), /no selectable text/);
});
