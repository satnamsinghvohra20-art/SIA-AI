const test = require("node:test");
const assert = require("node:assert/strict");
const { makePdfDataUrl } = require("./fixtures/pdfFixture");
const {
  processUploadedFile,
  validateProcessedFiles,
  formatMultimodalMessage,
  parseCsvToMarkdown,
  MAX_IMAGE_SIZE_BYTES,
  MAX_PDF_SIZE_BYTES,
  MAX_SPREADSHEET_SIZE_BYTES,
  MAX_DOC_CHARS,
  MAX_FILES_PER_MESSAGE,
} = require("../server/fileHandler");

async function makeXlsxDataUrl() {
  const [{ createWorkbook, addWorksheet }, { setCell }, { workbookToBytes }] = await Promise.all([
    import("@office-kit/xlsx/workbook"),
    import("@office-kit/xlsx/worksheet"),
    import("@office-kit/xlsx/io"),
  ]);
  const workbook = createWorkbook();
  const sales = addWorksheet(workbook, "Sales");
  setCell(sales, 1, 1, "Name");
  setCell(sales, 1, 2, "Amount");
  setCell(sales, 2, 1, "Satnam");
  setCell(sales, 2, 2, 125);
  const notes = addWorksheet(workbook, "Notes");
  setCell(notes, 1, 1, "Status");
  setCell(notes, 2, 1, "Ready");
  const bytes = await workbookToBytes(workbook, { mtime: new Date("2020-01-01T00:00:00Z") });
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(bytes).toString("base64")}`;
}

test("CSV previews preserve quoted commas, escaped quotes, multiline cells, and Markdown pipes", async () => {
  const csv = 'Name,Notes,Amount\r\n"Smith, Ana","line one\nline | two",3\r\n"Sam ""Ace""",ok,4\r\n';
  const file = await processUploadedFile({ name: "people.csv", type: "text/csv", textContent: csv });
  assert.equal(file.kind, "tabular");
  assert.match(file.summary, /Smith, Ana/);
  assert.match(file.summary, /line one<br>line \\\| two/);
  assert.match(file.summary, /Sam "Ace"/);
  assert.match(file.summary, /2 total rows/);
  assert.equal(validateProcessedFiles([file]), true);
});

test("TSV uploads are recognized and empty tables remain valid attachments", async () => {
  const tsv = await processUploadedFile({ name: "metrics.tsv", type: "text/tab-separated-values", textContent: "Metric\tValue\nlatency\t42ms\n" });
  assert.equal(tsv.kind, "tabular");
  assert.match(tsv.summary, /latency \| 42ms/);
  assert.match(parseCsvToMarkdown("", "empty.tsv"), /Empty CSV\/TSV file/);
  const empty = await processUploadedFile({ name: "empty.csv", type: "text/csv", textContent: "" });
  assert.equal(empty.kind, "tabular");
});

test("malformed quoted CSV fields are rejected instead of silently corrupting data", async () => {
  await assert.rejects(
    processUploadedFile({ name: "broken.csv", type: "text/csv", textContent: 'name,notes\nAda,"unfinished' }),
    /unclosed quoted field/,
  );
});

test("XLSX uploads extract multiple sheets and validate as tabular attachments", async () => {
  const file = await processUploadedFile({
    name: "sales.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    dataUrl: await makeXlsxDataUrl(),
  });
  assert.equal(file.kind, "tabular");
  assert.match(file.preview, /2 sheets/);
  assert.match(file.summary, /Sheet: Sales/);
  assert.match(file.summary, /Sheet: Notes/);
  assert.match(file.rawText, /Satnam\t125/);
  assert.equal(validateProcessedFiles([file]), true);
  assert.match(formatMultimodalMessage("summarize this", [file]), /Sheet: Sales/);
});

test("XLSX uploads reject malformed archives, non-XLSX data, and files over 10 MB", async () => {
  await assert.rejects(processUploadedFile({ name: "bad.xlsx", type: "application/octet-stream", dataUrl: "data:application/octet-stream;base64,QUJDRA==" }), /not a valid \.xlsx workbook/);
  await assert.rejects(
    processUploadedFile({ name: "broken.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", dataUrl: "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsDBA==" }),
    /could not read this Excel workbook/,
  );
  const encodedLength = Math.ceil((MAX_SPREADSHEET_SIZE_BYTES + 1) / 3) * 4;
  const oversized = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${"A".repeat(encodedLength)}`;
  await assert.rejects(processUploadedFile({ name: "large.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", dataUrl: oversized }), /maximum supported size is 10 MB/);
});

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
