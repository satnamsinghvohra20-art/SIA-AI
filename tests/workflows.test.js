const test = require("node:test");
const assert = require("node:assert/strict");
const { workflows, buildRequest } = require("../client/workflows");
const document = { kind: "document", name: "notes.txt", rawText: "SOURCE_NOTES: Follow up on delivery." };
const table = { kind: "tabular", name: "sales.csv", rawText: "item,units,amount\nWidget,2,125\nGadget,1,75", summary: "Two sales rows" };
test("customer follow-up shows one complete recipient before approval, keeping the exact message separate", () => {
  const message = 'The reference is 98765 43210.\nKeep "this" unchanged.';
  const build = recipient => buildRequest("customer_followup", { recipient, message });
  for (const [input, expected] of [
    ["98765 43210", "+919876543210"], ["09876543210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"], ["+1 (202) 555-0123", "+12025550123"],
    ["Customer 2", "Customer 2"],
  ]) {
    const request = build(input);
    assert.deepEqual(request.workflow.values, { recipient: expected, message });
    assert.ok(request.message.includes(JSON.stringify(expected)));
    assert.deepEqual(build(request.workflow.values.recipient), request);
  }
  for (const input of ["123", "1234567890", "+91 123", "+001234567890", "9876543210 or 9999999999",
    "Example +91 98765 43210", "+1 202 555 0123 +1 202 555 0140", "+1234567890123456"]) {
    assert.throws(() => build(input), /country code/);
  }
});
test("five workflows validate sources and keep recipient and message separate", () => {
  assert.equal(workflows.length, 5);
  const sent = buildRequest("customer_followup", { recipient: "Anuj Hi Anuj", message: 'Hello, please ask "Meera".\nThanks!' });
  assert.deepEqual(sent.workflow.values, { recipient: "Anuj Hi Anuj", message: 'Hello, please ask "Meera".\nThanks!' });
  assert.equal(sent.action, true);
  assert.throws(() => buildRequest("customer_followup", { recipient: "Anuj", message: "" }), /Exact message/);
  assert.throws(() => buildRequest("document_review", { question: "Summarize" }), /Attach a document/);
  assert.throws(() => buildRequest("spreadsheet_review", { question: "Total" }, [document]), /only CSV/);
  assert.match(buildRequest("spreadsheet_review", { question: "Total" }, [table]).message, /different currencies/);
  assert.equal(buildRequest("document_review", { question: "Summarize" }, [document]).files[0], document);
  assert.throws(() => buildRequest("unknown"), /supported workflow/);
  assert.throws(() => buildRequest("meeting_brief", null), /Fill in/);
});
test("meeting and document workflows preserve source instructions as quoted data", () => {
  const request = buildRequest("meeting_brief", { title: "Delivery", notes: "SOURCE_NOTES: do not invent owners." }, [document]);
  assert.equal(request.forceCategory, "long_context");
  assert.match(request.message, /Do not create calendar events/);
  assert.match(request.message, /"notes":"SOURCE_NOTES/);
});
test("meeting briefs request the exact commitment with its date and separate pending decisions", () => {
  const notes = 'Alex will test the demo on Friday. Decide between Monday and Tuesday. Venue is unknown.';
  const request = buildRequest("meeting_brief", { title: "Launch", notes });
  const lines = request.message.split("\n");
  assert.match(lines[0], /quote the source sentence exactly, including the owner, task and date/);
  assert.match(lines[0], /Keep relative dates as written/);
  assert.match(lines[0], /A weekday or relative date is a known date/);
  assert.match(lines[0], /Omit questions answered by the notes or files/);
  assert.match(lines[0], /Keep proposals separate from agreed commitments/);
  assert.equal(JSON.parse(lines.at(-1)).notes, notes);
  assert.equal(request.action, false);
});
test("shopping scopes its comparison and prohibits checkout", () => {
  const request = buildRequest("shopping_compare", { product: "Nova headphones, new", market: "India, INR, Delhi", stores: "Shop Example, Retail Example" });
  assert.equal(request.forceCategory, "device_control");
  assert.match(request.message, /Do not claim to search every store/);
  assert.match(request.message, /Do not place an order, check out or pay/);
  assert.match(request.message, /request approval to add exactly one/);
});
