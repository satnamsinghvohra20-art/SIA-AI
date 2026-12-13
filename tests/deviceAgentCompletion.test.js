const test = require("node:test");
const assert = require("node:assert/strict");
const { runOfflineHeuristic, stepLoop, isLowestPriceCartRequest } = require("../server/deviceControl/agentLoop");
const taskStore = require("../server/deviceControl/taskStore");

test("offline device fallback reports action failures instead of marking them done", async () => {
  const task = taskStore.createTask("offline-failure-test", "open calculator");
  const handled = await runOfflineHeuristic(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    executeActionImpl: async () => ({ ok: false, error: "The paired PC is disconnected." }),
  });

  assert.equal(handled, true);
  assert.equal(task.status, "error");
  assert.match(task.finalAnswer, /paired PC is disconnected/);
  assert.equal(task.log.at(-1).type, "error");
});

test("offline device fallback pauses risky actions for approval", async () => {
  const task = taskStore.createTask("offline-approval-test", "lock pc");
  const handled = await runOfflineHeuristic(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    executeActionImpl: async () => ({
      ok: false,
      needsConfirmation: true,
      confirmationId: "confirm-lock",
      note: "Locking the PC needs approval.",
    }),
  });

  assert.equal(handled, true);
  assert.equal(task.status, "awaiting_confirmation");
  assert.equal(task.pendingConfirmation.confirmationId, "confirm-lock");
  assert.equal(task.messages[0].tool_calls[0].id, task.pendingConfirmation.toolCallId);
});

test("device agent cannot claim success without a completed action", async () => {
  const task = taskStore.createTask("no-action-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir.", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /couldn't verify that action/i);
});

test("device agent relays a useful clarification when no tool call is needed", async () => {
  const task = taskStore.createTask("clarification-test", "open my calendar");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Which calendar should I open: Google Calendar or Outlook?", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.equal(result.finalAnswer, "Which calendar should I open: Google Calendar or Outlook?");
  assert.doesNotMatch(result.finalAnswer, /completed successfully|done, sir/i);
});

test("device agent suppresses model claims of success without a confirming tool result", async () => {
  const task = taskStore.createTask("false-success-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir. Calculator is open.", tool_calls: [] }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /couldn't verify/i);
});

test("device agent does not expose provider errors or claim success offline", async () => {
  const task = taskStore.createTask("provider-error-test", "summarize a poem about roses");
  const result = await stepLoop(task, {
    invokeModel: async () => { throw new Error("provider quota details should remain private"); },
  });

  assert.equal(result.status, "error");
  assert.doesNotMatch(result.finalAnswer, /provider quota details/);
  assert.match(result.finalAnswer, /no device action was completed/i);
});

test("lowest-price cart requests stream the verified offer before the next device action", async () => {
  const instruction = "find the less price for headphones and add it to the cart";
  assert.equal(isLowestPriceCartRequest(instruction), true);
  const task = taskStore.createTask("shopping-progress-test", instruction);
  const events = [];
  let calls = 0;
  const result = await stepLoop(task, {
    onStep: (entry) => events.push(entry.type),
    invokeModel: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          content: "Lowest verified offer: INR 2,499 at Example Store. I am adding that listing to your cart now.",
          tool_calls: [{ id: "unavailable-test-action", type: "function", function: { name: "test_only_missing_action", arguments: "{}" } }],
        };
      }
      return { content: "I could not complete the device action.", tool_calls: [] };
    },
  });

  assert.equal(result.status, "error");
  assert.deepEqual(events.slice(0, 2), ["progress", "action"]);
  assert.match(task.log[0].content, /INR 2,499 at Example Store/);
  assert.equal(isLowestPriceCartRequest("add headphones to my cart"), false);
});

test("shopping agent compares listings, announces the lowest offer, adds it, and checks the cart", async () => {
  const instruction = "Find the lowest price for the exact Nova X phone and add it to my cart";
  const task = taskStore.createTask("shopping-flow-test", instruction);
  const call = (id, name, args) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova X 256GB price compare retailer India" })] },
    { tool_calls: [call("results", "ui_read_screen", {})] },
    { tool_calls: [call("open-lowest", "open_url", { url: "https://shop.example/nova-x-256" })] },
    { tool_calls: [call("product", "ui_read_screen", {})] },
    {
      content: "Lowest verified offer: INR 29,999 at Shop Example. I checked Shop Example and Retail Example for the same 256GB model. Adding the lower offer now.",
      tool_calls: [call("add", "add_to_cart", {
        store: "Shop Example",
        item: "Nova X 256GB, black",
        quantity: 1,
        buttonText: "Add to Cart",
        x: 720,
        y: 640,
      })],
    },
    { tool_calls: [call("cart", "ui_read_screen", {})] },
    { content: "Added one Nova X 256GB to the cart. The cart shows INR 29,999." },
  ];
  const actions = [];
  const steps = [];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    onStep: (entry) => steps.push(entry),
    executeActionImpl: async (name, params) => {
      actions.push(name);
      if (name === "search_web") {
        return { ok: true, result: { visibleResults: "Shop Example INR 29,999; Retail Example INR 31,499" } };
      }
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 3
          ? [{ name: "Cart: Nova X 256GB, quantity 1, INR 29,999", role: "Text", x: 500, y: 300 }]
          : [{ name: screenReads === 1 ? "Search results: Shop Example INR 29,999; Retail Example INR 31,499" : "Nova X 256GB, black, INR 29,999, Add to Cart", role: "Text", x: 600, y: 500 }];
        return { ok: true, result: { visibleElements } };
      }
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "add_to_cart") return { ok: true, result: { clicked: true, item: params.item } };
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /Added one Nova X 256GB/);
  assert.deepEqual(actions, ["search_web", "ui_read_screen", "open_url", "ui_read_screen", "add_to_cart", "ui_read_screen"]);
  const progressIndex = steps.findIndex((entry) => entry.type === "progress");
  const addIndex = steps.findIndex((entry) => entry.type === "action" && entry.action === "add_to_cart");
  const cartReadIndex = steps.findIndex((entry, index) => index > addIndex && entry.type === "action" && entry.action === "ui_read_screen");
  assert.ok(progressIndex >= 0 && progressIndex < addIndex, "price/store update is visible before the add action");
  assert.ok(cartReadIndex > addIndex, "the agent reads the cart after adding");
  assert.equal(steps[progressIndex].content.includes("INR 29,999 at Shop Example"), true);
});
