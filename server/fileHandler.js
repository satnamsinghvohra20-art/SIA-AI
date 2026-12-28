const path = require("path");

/**
 * FILE HANDLER & MULTIMODAL INGESTION
 * -----------------------------------
 * Processes uploaded files (images, PDFs, CSVs, text/code) for Sia's multimodal reasoning.
 */

const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_SPREADSHEET_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_DOC_CHARS = 100000;
const MAX_PDF_PAGES = 150;
const MAX_SPREADSHEET_SHEETS = 10;
const MAX_SPREADSHEET_ROWS_PER_SHEET = 1000;
const MAX_SPREADSHEET_COLUMNS = 64;
const MAX_FILES_PER_MESSAGE = 10;
const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function inputError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function validateImageDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") {
    throw inputError("Image data is missing. Reattach the image and try again.");
  }

  const commaIndex = dataUrl.indexOf(",");
  const headerMatch = commaIndex > 0
    ? dataUrl.slice(0, commaIndex).match(/^data:(image\/[a-z0-9.+-]+);base64$/i)
    : null;
  const encoded = commaIndex > 0 ? dataUrl.slice(commaIndex + 1) : "";
  if (
    !headerMatch ||
    !ALLOWED_IMAGE_MIME_TYPES.has(headerMatch[1].toLowerCase()) ||
    !encoded ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    throw inputError("Unsupported or malformed image. Use PNG, JPEG, WebP, or GIF.");
  }

  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const sizeBytes = Math.floor((encoded.length * 3) / 4) - padding;
  if (sizeBytes > MAX_IMAGE_SIZE_BYTES) {
    throw inputError("Image is too large. The maximum supported size is 10 MB.");
  }

  return headerMatch[1].toLowerCase();
}

function decodePdfDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") throw inputError("PDF data is missing. Reattach the PDF and try again.");
  const commaIndex = dataUrl.indexOf(",");
  const header = commaIndex > 0 ? dataUrl.slice(0, commaIndex) : "";
  const encoded = commaIndex > 0 ? dataUrl.slice(commaIndex + 1) : "";
  if (
    !/^data:application\/pdf;base64$/i.test(header) ||
    !encoded ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    throw inputError("This PDF upload is malformed. Reattach the PDF and try again.");
  }
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const sizeBytes = Math.floor((encoded.length * 3) / 4) - padding;
  if (sizeBytes > MAX_PDF_SIZE_BYTES) throw inputError("PDF is too large. The maximum supported size is 10 MB.");

  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 5 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw inputError("The selected file is not a valid PDF.");
  }
  return new Uint8Array(bytes);
}

function decodeXlsxDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") throw inputError("Excel workbook data is missing. Reattach the .xlsx file and try again.");
  const commaIndex = dataUrl.indexOf(",");
  const header = commaIndex > 0 ? dataUrl.slice(0, commaIndex) : "";
  const encoded = commaIndex > 0 ? dataUrl.slice(commaIndex + 1) : "";
  if (
    !/^data:application\/(?:vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|octet-stream);base64$/i.test(header) ||
    !encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    throw inputError("This Excel upload is malformed. Reattach a valid .xlsx workbook and try again.");
  }
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const sizeBytes = Math.floor((encoded.length * 3) / 4) - padding;
  if (sizeBytes > MAX_SPREADSHEET_SIZE_BYTES) throw inputError("Excel workbook is too large. The maximum supported size is 10 MB.");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw inputError("The selected file is not a valid .xlsx workbook.");
  }
  return bytes;
}

async function extractXlsxText(dataUrl) {
  const bytes = decodeXlsxDataUrl(dataUrl);
  let workbook;
  try {
    const [{ loadWorkbookStream }, { fromBuffer }, { cellValueAsString }] = await Promise.all([
      import("@office-kit/xlsx/streaming"),
      import("@office-kit/xlsx/node"),
      import("@office-kit/xlsx/cell"),
    ]);
    workbook = await loadWorkbookStream(fromBuffer(bytes), {
      decompressionLimits: {
        maxEntryUncompressedBytes: 32 * 1024 * 1024,
        maxTotalUncompressedBytes: 64 * 1024 * 1024,
        maxCompressionRatio: 500,
      },
      contentLimits: { maxCells: 65065, maxRows: MAX_SPREADSHEET_ROWS_PER_SHEET + 1 },
    });
    if (workbook.sheetNames.length > MAX_SPREADSHEET_SHEETS) {
      throw inputError(`Excel workbook has ${workbook.sheetNames.length} sheets; the limit is ${MAX_SPREADSHEET_SHEETS}.`);
    }
    const rawSections = [];
    const previewSections = [];
    let charCount = 0;
    let truncated = false;
    for (const sheetName of workbook.sheetNames) {
      if (charCount >= MAX_DOC_CHARS) { truncated = true; break; }
      const rows = [];
      let rowsSeen = 0;
      let sheetTruncated = false;
      const sheet = workbook.openWorksheet(sheetName);
      for await (const row of sheet.iterValues({ minRow: 1, maxRow: MAX_SPREADSHEET_ROWS_PER_SHEET + 1, minCol: 1, maxCol: MAX_SPREADSHEET_COLUMNS + 1 })) {
        rowsSeen += 1;
        if (rowsSeen > MAX_SPREADSHEET_ROWS_PER_SHEET) { sheetTruncated = true; break; }
        if (row.length > MAX_SPREADSHEET_COLUMNS) sheetTruncated = true;
        const values = row.slice(0, MAX_SPREADSHEET_COLUMNS).map((value) => cellValueAsString(value));
        if (values.some((value) => value !== "")) rows.push(values);
      }
      if (rows.length === 0) continue;
      truncated ||= sheetTruncated;
      const headerCount = Math.max(...rows.map((row) => row.length));
      const paddedRows = rows.map((row) => Array.from({ length: headerCount }, (_, i) => escapeMarkdownCell(row[i] ?? "")));
      const rawSection = `--- Sheet: ${sheetName} ---\n${rows.map((row) => row.join("\t")).join("\n")}`;
      const remaining = MAX_DOC_CHARS - charCount;
      rawSections.push(rawSection.slice(0, remaining));
      charCount += Math.min(rawSection.length, remaining);
      if (rawSection.length > remaining) truncated = true;
      previewSections.push(`### Sheet: ${sheetName}\n| ${paddedRows[0].join(" | ")} |\n| ${Array.from({ length: headerCount }, () => "---").join(" | ")} |\n${paddedRows.slice(1, 11).map((row) => `| ${row.join(" | ")} |`).join("\n")}`);
    }
    const text = rawSections.join("\n\n").slice(0, MAX_DOC_CHARS).trim();
    if (!text) throw inputError("This Excel workbook contains no readable cell values.");
    return { text, summary: previewSections.join("\n\n").slice(0, 12000), sheets: workbook.sheetNames.length, truncated };
  } catch (error) {
    if (Number.isInteger(error.statusCode)) throw error;
    throw inputError("SIA could not read this Excel workbook. It may be damaged, encrypted, or exceed the safe workbook limits.");
  } finally {
    if (workbook) await workbook.close().catch(() => {});
  }
}

async function extractPdfText(dataUrl) {
  const data = decodePdfDataUrl(dataUrl);
  let loadingTask;
  try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    loadingTask = getDocument({ data, verbosity: 0, useSystemFonts: true });
    const document = await loadingTask.promise;
    if (document.numPages > MAX_PDF_PAGES) {
      throw inputError(`PDF has ${document.numPages} pages; the limit is ${MAX_PDF_PAGES} pages.`);
    }

    const textPages = [];
    let charCount = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages && charCount < MAX_DOC_CHARS; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items.map((item) => `${item.str || ""}${item.hasEOL ? "\n" : " "}`).join("").trim();
      if (pageText) {
        const boundedPageText = pageText.slice(0, MAX_DOC_CHARS - charCount);
        textPages.push(`--- Page ${pageNumber} ---\n${boundedPageText}`);
        charCount += boundedPageText.length;
      }
      page.cleanup();
    }
    const text = textPages.join("\n\n").slice(0, MAX_DOC_CHARS).trim();
    if (!text) throw inputError("This PDF has no selectable text. Scanned PDFs need OCR before SIA can read them.");
    return { text, pages: document.numPages, truncated: charCount >= MAX_DOC_CHARS };
  } catch (error) {
    if (Number.isInteger(error.statusCode)) throw error;
    throw inputError("SIA could not read this PDF. It may be damaged, encrypted, or unsupported.");
  } finally {
    if (loadingTask) await loadingTask.destroy().catch(() => {});
  }
}

function isImageMime(mimeType = "") {
  return (
    mimeType.startsWith("image/") ||
    /\.(png|jpg|jpeg|webp|gif|bmp)$/i.test(mimeType)
  );
}

function isTabular(mimeType = "", fileName = "") {
  return (
    mimeType.includes("csv") ||
    mimeType.includes("spreadsheet") ||
    /\.(csv|tsv)$/i.test(fileName)
  );
}

function isDocumentOrCode(fileName = "") {
  return /\.(txt|md|json|js|ts|py|html|css|cpp|c|java|go|rs|sh|ps1|sql|yaml|yml|xml)$/i.test(fileName);
}

function detectTableDelimiter(text) {
  let commas = 0;
  let tabs = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') i += 1;
      else quoted = !quoted;
    } else if (!quoted && (char === "\n" || char === "\r")) {
      break;
    } else if (!quoted && char === ",") commas += 1;
    else if (!quoted && char === "\t") tabs += 1;
  }
  return tabs > commas ? "\t" : ",";
}

function parseDelimitedRows(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
      if (char === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      cell += char;
    }
  }
  if (quoted) throw inputError("This CSV/TSV file has an unclosed quoted field. Fix the file and attach it again.");
  row.push(cell);
  if (row.some((value) => value.length > 0)) rows.push(row);
  return rows;
}

function escapeMarkdownCell(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

/** Parses CSV/TSV with quoted delimiters and embedded newlines into a preview. */
function parseCsvToMarkdown(csvText, fileName = "CSV Dataset", maxRows = 10) {
  const rows = parseDelimitedRows(csvText, detectTableDelimiter(csvText));
  if (rows.length === 0) return `(Empty CSV/TSV file: ${fileName})`;
  const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").trim());
  const formatRow = (cells) => `| ${Array.from({ length: headers.length }, (_, index) => escapeMarkdownCell(cells[index] ?? "")).join(" | ")} |`;
  const headerRow = formatRow(headers);
  const separatorRow = `| ${headers.map(() => "---").join(" | ")} |`;
  const dataRows = rows.slice(1, maxRows + 1).map(formatRow);
  const preview = [headerRow, separatorRow, ...dataRows].join("\n");
  const totalRows = rows.length - 1;
  return `### ${fileName} (${totalRows} total rows, showing first ${Math.min(totalRows, maxRows)}):\n${preview}`;
}

/**
 * Normalizes uploaded files and builds OpenRouter-compatible multimodal payload.
 */
async function processUploadedFile({ name, type, dataUrl, textContent }) {
  if (typeof name !== "string" || !name.trim() || name.length > 255) {
    throw inputError("File name is required.");
  }
  if (type !== undefined && typeof type !== "string") {
    throw inputError("File type is invalid.");
  }
  const ext = path.extname(name || "").toLowerCase();
  const mime = type || "application/octet-stream";

  if (isImageMime(mime) || /\.(png|jpe?g|webp|gif)$/i.test(name)) {
    const imageMime = validateImageDataUrl(dataUrl);
    return {
      kind: "image",
      name,
      mime: imageMime,
      dataUrl, // Base64 data URL
      preview: `[Attached Image: ${name}]`,
    };
  }

  if (mime.toLowerCase() === "application/pdf" || /\.pdf$/i.test(name)) {
    const extracted = await extractPdfText(dataUrl);
    return {
      kind: "document",
      name,
      ext: ".pdf",
      rawText: extracted.text,
      preview: `[PDF Attachment: ${name} (${extracted.pages} pages${extracted.truncated ? ", text truncated" : ""})]`,
    };
  }

  if (ext === ".xlsx") {
    const extracted = await extractXlsxText(dataUrl, name);
    return {
      kind: "tabular",
      name,
      summary: extracted.summary,
      rawText: extracted.text,
      preview: `[Excel Workbook: ${name} (${extracted.sheets} sheets${extracted.truncated ? ", content truncated" : ""})]`,
    };
  }

  if (textContent !== undefined && typeof textContent !== "string") {
    throw inputError("Text file content is invalid.");
  }

  if (isTabular(mime, name) && textContent !== undefined) {
    const boundedText = textContent.slice(0, MAX_DOC_CHARS);
    return {
      kind: "tabular",
      name,
      summary: parseCsvToMarkdown(boundedText, name),
      rawText: boundedText,
      preview: `[CSV Dataset: ${name}]`,
    };
  }

  if (textContent) {
    const truncated = textContent.slice(0, MAX_DOC_CHARS);
    return {
      kind: "document",
      name,
      ext,
      rawText: truncated,
      preview: `[File Attachment: ${name} (${truncated.length} chars)]`,
    };
  }

  return {
    kind: "unsupported",
    name,
    preview: `[Attached File: ${name}]`,
  };
}

function validateProcessedFiles(files) {
  if (!Array.isArray(files)) throw inputError("files must be an array.");
  if (files.length > MAX_FILES_PER_MESSAGE) {
    throw inputError(`Attach no more than ${MAX_FILES_PER_MESSAGE} files to one message.`);
  }

  for (const file of files) {
    if (!file || typeof file !== "object" || typeof file.name !== "string" || !file.name.trim() || file.name.length > 255) {
      throw inputError("An attachment has invalid file metadata.");
    }
    if (file.kind === "image") {
      const mime = validateImageDataUrl(file.dataUrl);
      if (file.mime && file.mime.toLowerCase() !== mime) {
        throw inputError("Image type does not match its data. Reattach the image and try again.");
      }
      continue;
    }
    if (file.kind === "document" || file.kind === "tabular") {
      if (typeof file.rawText !== "string" || file.rawText.length > MAX_DOC_CHARS) {
        throw inputError("An attachment contains invalid or oversized text. Reattach the file and try again.");
      }
      if (file.kind === "tabular" && typeof file.summary !== "string") {
        throw inputError("A CSV/TSV attachment is incomplete. Reattach the file and try again.");
      }
      continue;
    }
    throw inputError(`Unsupported attachment: ${file.name}`);
  }

  return true;
}

/**
 * Constructs the message content payload for OpenRouter.
 * For images, creates OpenAI-style array of text + image_url parts.
 * For text/documents/CSV, inlines the extracted data cleanly.
 */
function formatMultimodalMessage(userText, files = []) {
  if (!files || files.length === 0) {
    return userText;
  }

  const imageFiles = files.filter((f) => f.kind === "image" && f.dataUrl);
  const textFiles = files.filter((f) => f.kind === "document" || f.kind === "tabular");

  let textAttachmentsBlock = "";
  if (textFiles.length > 0) {
    textAttachmentsBlock = "\n\n" + textFiles.map((f) => {
      if (f.kind === "tabular") {
        return `--- Attached File: ${f.name} ---\n${f.summary}\n\nFull Raw Data:\n${f.rawText}\n--- End of ${f.name} ---`;
      }
      return `--- Attached File: ${f.name} ---\n${f.rawText}\n--- End of ${f.name} ---`;
    }).join("\n\n");
  }

  const fullPromptText = `${userText}${textAttachmentsBlock}`;

  if (imageFiles.length === 0) {
    return fullPromptText;
  }

  // OpenRouter Multimodal format (array of content blocks)
  const contentParts = [
    { type: "text", text: fullPromptText },
    ...imageFiles.map((img) => ({
      type: "image_url",
      image_url: {
        url: img.dataUrl,
      },
    })),
  ];

  return contentParts;
}

module.exports = {
  processUploadedFile,
  validateProcessedFiles,
  formatMultimodalMessage,
  detectTableDelimiter,
  parseDelimitedRows,
  parseCsvToMarkdown,
  MAX_IMAGE_SIZE_BYTES,
  MAX_PDF_SIZE_BYTES,
  MAX_SPREADSHEET_SIZE_BYTES,
  MAX_DOC_CHARS,
  MAX_FILES_PER_MESSAGE,
  MAX_PDF_PAGES,
  extractPdfText,
  extractXlsxText,
};
