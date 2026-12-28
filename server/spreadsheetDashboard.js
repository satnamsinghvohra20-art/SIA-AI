const { detectTableDelimiter, parseDelimitedRows } = require("./fileHandler");

const DASHBOARD_REQUEST = /\b(?:dashboards?|dashbord|overviews?|summary|summaries)\b/i;

function safeLabel(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "&#96;")
    .trim()
    .slice(0, 120);
}

function normalizeHeader(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function numericCell(value) {
  const source = String(value ?? "").trim();
  if (!source || /^(?:n\/?a|none|null|[-–—])$/i.test(source)) return null;
  const parenthesizedNegative = /^\(.*\)$/.test(source);
  const withoutCurrency = source
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .replace(/\b(?:INR|USD|EUR|GBP|CAD|AUD)\b/gi, "")
    .replace(/[₹$€£¥,\s]/g, "")
    .replace(/%$/, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(withoutCurrency)) return null;
  const number = Number(withoutCurrency) * (parenthesizedNegative ? -1 : 1);
  return Number.isFinite(number) ? number : null;
}

function sheetSections(file) {
  const text = typeof file?.rawText === "string" ? file.rawText : "";
  const markers = [...text.matchAll(/^--- Sheet: (.*?) ---\r?$/gm)];
  if (!markers.length) return [{ name: file?.name || "Attached table", text }];
  return markers.map((match, index) => {
    const start = match.index + match[0].length;
    const end = markers[index + 1]?.index ?? text.length;
    return { name: match[1], text: text.slice(start, end).replace(/^\r?\n/, "").trim() };
  });
}

function parseTables(files) {
  const tables = [];
  for (const file of files || []) {
    if (file?.kind !== "tabular" || typeof file.rawText !== "string") continue;
    for (const section of sheetSections(file)) {
      let rows;
      try {
        rows = parseDelimitedRows(section.text, detectTableDelimiter(section.text));
      } catch {
        return null;
      }
      if (!rows.length) continue;
      const headers = rows[0].map((header, index) => safeLabel(String(header).replace(/^\uFEFF/, "").trim() || `Column ${index + 1}`));
      const dataRows = rows.slice(1).filter(row => row.some(cell => String(cell ?? "").trim() !== ""));
      if (headers.length && dataRows.length) {
        tables.push({ fileName: safeLabel(file.name || "Attached table"), sheetName: safeLabel(section.name), headers, rows: dataRows, truncated: /content truncated/i.test(file.preview || "") });
      }
    }
  }
  return tables.length ? tables : null;
}

function findColumn(headers, matchers) {
  for (const matcher of matchers) {
    const index = headers.findIndex(header => matcher.test(normalizeHeader(header)));
    if (index >= 0) return index;
  }
  return -1;
}

function get(row, index) {
  return index >= 0 && index < row.length ? String(row[index] ?? "").trim() : "";
}

function addToGroup(groups, label, value) {
  const key = String(label ?? "").trim();
  if (!key || !Number.isFinite(value)) return;
  groups.set(key, (groups.get(key) || 0) + value);
}

function formatNumber(value) {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(rounded);
}

function rankingTable(title, groups) {
  const ranked = [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (!ranked.length) return "";
  return `### ${title}\n\n| Rank | Name | Net sales |\n| ---: | --- | ---: |\n${ranked.map(([name, amount], index) => `| ${index + 1} | ${safeLabel(name)} | ${formatNumber(amount)} |`).join("\n")}`;
}

function analyzeTable(table) {
  const { headers, rows } = table;
  const quantityIndex = findColumn(headers, [/^(?:quantity|qty|units|unitssold)$/]);
  const unitPriceIndex = findColumn(headers, [/^(?:unitprice|priceperunit|unitcost|rate)$/]);
  const grossIndex = findColumn(headers, [/^(?:totalamount|grosssales|grossamount|totalgross)$/]);
  const netIndex = findColumn(headers, [/^(?:netsales|netamount|netrevenue)$/]);
  const discountIndex = findColumn(headers, [/^(?:discountamount|discountvalue)$/]);
  const discountPercentIndex = findColumn(headers, [/^(?:discountpercent|discountpercentage|discountpct|discount)$/]);
  const productIndex = findColumn(headers, [/^(?:product|productname|item|itemname)$/]);
  const cityIndex = findColumn(headers, [/^(?:city|town)$/]);
  const salespersonIndex = findColumn(headers, [/^(?:salesperson|salesrep|representative|rep)$/]);
  const idIndex = findColumn(headers, [/^(?:orderid|transactionid|invoiceid|recordid|id)$/]);

  const hasSalesInputs = quantityIndex >= 0 && (unitPriceIndex >= 0 || grossIndex >= 0);
  const amountColumns = [grossIndex, discountIndex, netIndex].filter(index => index >= 0);
  const blankAmountCounts = new Map(amountColumns.map(index => [index, 0]));
  const grossValues = [];
  const discountValues = [];
  const netValues = [];
  const productGroups = new Map();
  const cityGroups = new Map();
  const salespersonGroups = new Map();
  const seenIds = new Set();
  let duplicateIds = 0;
  let missingInputs = 0;
  let recomputedRows = 0;
  let suppliedNetRows = 0;

  for (const row of rows) {
    for (const index of amountColumns) if (!get(row, index)) blankAmountCounts.set(index, blankAmountCounts.get(index) + 1);
    if (idIndex >= 0) {
      const id = get(row, idIndex);
      if (id && seenIds.has(id)) duplicateIds += 1;
      if (id) seenIds.add(id);
    }

    const quantity = numericCell(get(row, quantityIndex));
    const unitPrice = numericCell(get(row, unitPriceIndex));
    const providedGross = numericCell(get(row, grossIndex));
    const providedDiscount = numericCell(get(row, discountIndex));
    const providedNet = numericCell(get(row, netIndex));
    if (providedNet !== null) suppliedNetRows += 1;
    let gross = providedGross;
    if (gross === null && quantity !== null && unitPrice !== null) gross = quantity * unitPrice;
    let discount = providedDiscount;
    if (discount === null && gross !== null && discountPercentIndex >= 0) {
      const percent = numericCell(get(row, discountPercentIndex));
      if (percent !== null) discount = gross * percent / 100;
    }
    if (discount === null && gross !== null) discount = 0;
    let net = providedNet;
    if (net === null && gross !== null && discount !== null) {
      net = gross - discount;
      if (providedGross === null || providedNet === null) recomputedRows += 1;
    }
    if (hasSalesInputs && quantity !== null && (unitPrice !== null || providedGross !== null) && net === null) missingInputs += 1;
    if (gross !== null) grossValues.push(gross);
    if (discount !== null) discountValues.push(discount);
    if (net !== null) {
      netValues.push(net);
      addToGroup(productGroups, get(row, productIndex), net);
      addToGroup(cityGroups, get(row, cityIndex), net);
      addToGroup(salespersonGroups, get(row, salespersonIndex), net);
    }
  }

  const sum = values => values.reduce((total, value) => total + value, 0);
  const grossTotal = sum(grossValues);
  const discountTotal = sum(discountValues);
  const netTotal = sum(netValues);
  const metrics = [];
  if (grossValues.length) metrics.push(["Gross sales", formatNumber(grossTotal), hasSalesInputs ? "sum(Quantity × Unit Price) or supplied gross amount" : "sum of populated gross amount values"]);
  if (discountValues.length && (discountValues.some(value => value !== 0) || discountIndex >= 0 || discountPercentIndex >= 0)) metrics.push(["Discounts", formatNumber(discountTotal), discountPercentIndex >= 0 ? "gross amount × discount percentage" : "sum of populated discount amounts"]);
  if (netValues.length) metrics.push(["Net sales", formatNumber(netTotal), suppliedNetRows === rows.length ? "sum of supplied net sales" : "gross sales − discounts"]);
  if (netValues.length) metrics.push(["Average net sales per row", formatNumber(netTotal / netValues.length), `net sales ÷ ${netValues.length} rows with a value`]);

  const distinctProducts = productGroups.size;
  const quality = [];
  if (table.truncated) quality.push("The uploaded workbook preview says content was truncated; the calculations cover only the extracted rows.");
  if (amountColumns.length && amountColumns.every(index => blankAmountCounts.get(index) === rows.length) && hasSalesInputs) {
    const names = amountColumns.map(index => `\`${safeLabel(headers[index])}\``).join(", ");
    quality.push(`${names} are blank for all ${rows.length} rows; gross, discount and net figures were recomputed from the populated quantity, price and discount fields.`);
  } else if (recomputedRows) {
    quality.push(`Recomputed missing sales values for ${recomputedRows} rows from available source columns.`);
  }
  if (missingInputs) quality.push(`${missingInputs} rows lacked enough numeric quantity/price data to calculate net sales and were excluded from sales totals.`);
  if (duplicateIds) quality.push(`${duplicateIds} repeated values were found in \`${safeLabel(headers[idIndex])}\`; rows were retained and not deduplicated.`);
  if (!quality.length) quality.push("No missing sales inputs or duplicate IDs were detected in the columns used.");

  const sections = [
    `## ${table.sheetName === table.fileName ? table.fileName : `${table.fileName} — ${table.sheetName}`} (${rows.length} data rows, ${headers.length} columns)`,
  ];
  if (metrics.length) {
    sections.push(`| Metric | Value | Basis |\n| --- | ---: | --- |\n${metrics.map(([name, value, basis]) => `| ${name} | ${value} | ${safeLabel(basis)} |`).join("\n")}`);
  } else {
    sections.push("No supported sales total could be calculated from the available columns. The source rows and headers were read, but the table does not expose compatible numeric sales fields.");
  }
  if (distinctProducts) sections.push(rankingTable("Top products by net sales", productGroups));
  if (cityGroups.size) sections.push(rankingTable("Top cities by net sales", cityGroups));
  if (salespersonGroups.size) sections.push(rankingTable("Top salespeople by net sales", salespersonGroups));
  sections.push(`### Data quality\n\n${quality.map(item => `- ${item}`).join("\n")}\n- Source currency is not stated in the workbook; values are shown without a currency symbol.`);
  return sections.join("\n\n");
}

function buildSpreadsheetDashboard(message, files) {
  if (!Array.isArray(files) || !files.some(file => file?.kind === "tabular") || !DASHBOARD_REQUEST.test(String(message || ""))) return null;
  const tables = parseTables(files);
  if (!tables) return null;
  return `# Spreadsheet dashboard\n\n${tables.map(analyzeTable).join("\n\n")}`;
}

module.exports = { buildSpreadsheetDashboard, parseTables, analyzeTable, numericCell };
