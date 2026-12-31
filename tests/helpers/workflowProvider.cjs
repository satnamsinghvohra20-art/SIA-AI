// Loaded only by isolated tests with node --require. No production imports.
const fs = require("node:fs");
const provider = require("../../server/openrouterClient");
provider.refreshAccountTier = async () => ({ checked: true });
provider.isFreeTierAccount = () => true;
function observe(kind, options) {
  if (process.env.SIA_WORKFLOW_TEST_LOG) fs.appendFileSync(process.env.SIA_WORKFLOW_TEST_LOG,
    JSON.stringify({ kind, messages: options.messages }) + "\n");
}
function fixtureAnswer(messages) {
  const content = messages.at(-1)?.content;
  const text = typeof content === "string" ? content : content?.find(part => part.type === "text")?.text || "";
  if (text.includes("SIA_FIXTURE_FAIL")) throw new Error("Simulated provider outage");
  const lines = text.split("\n").filter(line => /SOURCE_|units,amount|Widget,|Gadget,|Attached File:/.test(line));
  return "Fixture report (simulated model).\n" + lines.join("\n") +
    (text.includes("Widget,2,125") ? "\nComputed fixture total: 2 × 125 + 1 × 75 = INR 325." : "");
}
provider.callOpenRouter = async options => {
  observe("council", options);
  const input = JSON.stringify(options.messages.at(-1).content);
  if (input.includes("SIA_SYNTHESIS_TIMEOUT") && input.includes("### Specialist 1:")) {
    throw Object.assign(new Error("private timeout details"), { code: "AI_PROVIDER_TIMEOUT" });
  }
  return { content: fixtureAnswer(options.messages), model: options.model, latencyMs: 1 };
};
provider.streamOpenRouterCompletion = async options => {
  observe("stream", options);
  const content = fixtureAnswer(options.messages);
  options.onChunk?.({ type: "token", content, done: false });
  if (JSON.stringify(options.messages).includes("SIA_FIXTURE_TRUNCATED")) {
    throw Object.assign(new Error("Fixture output limit"), { code: "AI_RESPONSE_TRUNCATED" });
  }
  return { answer: content, model: options.model, latencyMs: 1 };
};
provider.callOpenRouterWithTools = async options => {
  const count = options.messages.filter(message => message.role === "tool").length;
  const sequence = [
    ["search_web", { query: "Nova headphones prices" }],
    ["ui_read_screen", { target: "browser" }],
    ["open_url", { url: "https://shop.example/nova" }],
    ["ui_read_screen", { target: "browser" }],
    ["add_to_cart", { store: "Shop Example", item: "Nova headphones", quantity: 1, buttonText: "Add to Cart", x: 30, y: 50 }],
    ["ui_read_screen", { target: "browser" }],
  ];
  if (!sequence[count]) return { content: "Verified one Nova headphones in the cart at Shop Example for INR 2,499 including free delivery." };
  const [name, params] = sequence[count];
  return { tool_calls: [{ id: "fixture-call-" + count, type: "function", function: { name, arguments: JSON.stringify(params) } }] };
};
