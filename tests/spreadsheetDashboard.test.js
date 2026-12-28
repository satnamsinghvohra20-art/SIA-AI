const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSpreadsheetDashboard, numericCell, parseTables } = require("../server/spreadsheetDashboard");

test("numericCell reads formatted amounts and negative values without guessing text", () => {
  assert.equal(numericCell("₹12,345.50"), 12345.5);
  assert.equal(numericCell("(1,250)"), -1250);
  assert.equal(numericCell("10%"), 10);
  assert.equal(numericCell("not available"), null);
});

test("sales dashboard computes missing amount columns and ranks groups", () => {
  const file = {
    kind: "tabular",
    name: "sales.xlsx",
    preview: "",
    rawText: [
      "--- Sheet: Sales_Data ---",
      "Order_ID\tProduct\tCity\tQuantity\tUnit_Price\tDiscount (%)\tTotal_Amount\tDiscount_Amount\tNet_Sales",
      "A-1\tLaptop\tDelhi\t2\t100\t10\t\t\t",
      "A-2\tLaptop\tDelhi\t1\t100\t0\t\t\t",
      "A-3\tMouse\tPune\t4\t25\t20\t\t\t",
    ].join("\n"),
  };

  const answer = buildSpreadsheetDashboard("make the dashboard of analysis", [file]);
  assert.match(answer, /3 data rows, 9 columns/);
  assert.match(answer, /Gross sales \| 400/);
  assert.match(answer, /Discounts \| 40/);
  assert.match(answer, /Net sales \| 360/);
  assert.match(answer, /gross sales − discounts/);
  assert.match(answer, /Average net sales per row \| 120/);
  assert.match(answer, /\| 1 \| Laptop \| 280 \|/);
  assert.match(answer, /`Total_Amount`, `Discount_Amount`, `Net_Sales` are blank for all 3 rows/);
  assert.match(answer, /currency is not stated/);
});

test("dashboard handles quoted delimiters, duplicate IDs, and escaped labels", () => {
  const answer = buildSpreadsheetDashboard("sales overview", [{
    kind: "tabular",
    name: "report.csv",
    rawText: [
      "Order ID,Product,Quantity,Unit Price,Net Sales",
      '1,"Widget, large",2,15,30',
      '1,"<script>|item",1,5,5',
    ].join("\n"),
  }]);
  assert.match(answer, /repeated values were found/);
  assert.match(answer, /Widget, large/);
  assert.doesNotMatch(answer, /<script>/);
  assert.match(answer, /&lt;script&gt;\\\|item/);
});

test("dashboard recognizes supported misspelling and leaves unrelated requests on normal routing", () => {
  const file = { kind: "tabular", name: "sales.csv", rawText: "Product,Quantity,Unit Price\nPen,2,3" };
  assert.match(buildSpreadsheetDashboard("make the dashbord", [file]), /^# Spreadsheet dashboard/);
  assert.equal(buildSpreadsheetDashboard("explain the third row", [file]), null);
  assert.equal(buildSpreadsheetDashboard("make a dashboard", [{ ...file, kind: "document" }]), null);
});

test("dashboard reads multiple workbook sheets and notes truncated data", () => {
  const answer = buildSpreadsheetDashboard("show a sales summary", [{
    kind: "tabular",
    name: "multi.xlsx",
    preview: "Workbook content truncated",
    rawText: [
      "--- Sheet: East ---",
      "Product\tQuantity\tUnit Price",
      "Pen\t2\t3",
      "--- Sheet: West ---",
      "Product\tQuantity\tUnit Price",
      "Book\t1\t12",
    ].join("\n"),
  }]);
  assert.match(answer, /multi\.xlsx — East/);
  assert.match(answer, /multi\.xlsx — West/);
  assert.match(answer, /preview says content was truncated/);
  assert.match(answer, /Gross sales \| 6/);
  assert.match(answer, /Gross sales \| 12/);
});
