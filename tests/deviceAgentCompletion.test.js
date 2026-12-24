const test = require("node:test");
const assert = require("node:assert/strict");
const { startTask, getTaskSnapshot, runOfflineHeuristic, stepLoop, isLowestPriceCartRequest, localToolsForInstruction, toolsForTaskTurn, localMessagesForInstruction, messagesForTaskTurn, answerOnlyFollowup, cartContainsItem } = require("../server/deviceControl/agentLoop");
const taskStore = require("../server/deviceControl/taskStore");
const { confirmPending } = require("../server/deviceControl/agentLoop");
const desktopBridge = require("../server/deviceControl/desktopBridge");

function productPageElements(details, x = 700, y = 500) {
  return [
    { name: details, role: "Product details", x, y },
    { name: "Add to Cart", role: "Button", enabled: true, x, y: y + 40 },
  ];
}

for (const failure of ["disconnect", "missing result", "malformed arguments", "nested error"]) {
  test("failed launch stops dependent typing: " + failure, async () => {
    const task = taskStore.createTask("failed-launch-" + failure, "Launch the editor and type my note");
    const executed = [];
    let turns = 0;
    const result = await stepLoop(task, {
      invokeModel: async () => {
        turns++;
        return { tool_calls: [
          { id: "launch", type: "function", function: { name: "open_app", arguments: failure === "malformed arguments" ? "{" : '{"app":"notepad"}' } },
          { id: "type", type: "function", function: { name: "ui_type", arguments: '{"text":"private note"}' } },
        ] };
      },
      executeActionImpl: async name => {
        executed.push(name);
        if (failure === "disconnect") throw new Error("PC disconnected");
        if (failure === "nested error") return { ok: true, result: { success: false, error: "No window" } };
        return undefined;
      },
    });
    assert.equal(turns, 1);
    assert.equal(result.status, "error");
    assert.match(result.finalAnswer, /open app failed/i);
    assert.deepEqual(executed, failure === "malformed arguments" ? [] : ["open_app"]);
    assert.equal(result.pendingConfirmation, null);
  });
}

for (const change of ["price", "stock", "delivery", "currency"]) {
  test("a later product inspection revokes cart approval on changed " + change, async () => {
    const task = taskStore.createTask("offer-change-" + change, "Find the lowest price for Nova headphones and add them to my cart");
    const names = ["search_web", "ui_read_screen", "open_url", "ui_read_screen", "ui_read_screen", "add_to_cart"];
    let turn = 0, read = 0, clicks = 0;
    const result = await stepLoop(task, {
      invokeModel: async () => {
        const name = names[turn++];
        if (!name) return { content: "Added to cart" };
        const args = name === "add_to_cart" ? { store: "Shop Example", item: "Nova headphones", quantity: 1 } : {};
        return { tool_calls: [{ id: "call" + turn, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
      },
      executeActionImpl: async name => {
        if (name === "add_to_cart") clicks++;
        if (name !== "ui_read_screen") return { ok: true, result: { openedUrl: "https://shop.example/nova" } };
        if (++read === 1) return { ok: true, result: { visibleElements: [
          { name: "Shop Example: Nova headphones INR 2,499 free delivery" },
          { name: "Retail Example: Nova headphones INR 2,999 free delivery" },
        ] } };
        const elements = productPageElements("Nova headphones INR 2,499");
        if (read === 3) {
          assert.equal(task.priceCartState.productPageVerified, true);
          if (change === "price") elements[0].name = "Nova headphones INR 3,499";
          if (change === "stock") elements[0].name += " sold out";
          if (change === "delivery") elements.push({ name: "Delivery INR 700" });
          if (change === "currency") elements[0].name = "Nova headphones USD 2,499";
        }
        return { ok: true, result: { visibleElements: elements } };
      },
    });
    assert.equal(read, 3);
    assert.equal(clicks, 0);
    assert.equal(result.status, "error");
    assert.equal(task.priceCartState.productPageVerified, false);
    assert.match(result.finalAnswer, /couldn't confirm the same price/);
  });
}

test("background device tasks return promptly and expose the verified final snapshot", async () => {
  let releaseFirstModelTurn;
  const firstModelTurn = new Promise((resolve) => { releaseFirstModelTurn = resolve; });
  let modelCalls = 0;
  const sessionId = "background-device-progress";

  const initial = await startTask({
    sessionId,
    instruction: "Check this PC and report its operating system.",
    background: true,
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return firstModelTurn;
      return { content: "This PC is running Windows (x64).", tool_calls: [] };
    },
    executeActionImpl: async (name) => ({
      ok: name === "get_system_info",
      result: { platform: "Windows", architecture: "x64" },
    }),
  });

  assert.equal(initial.status, "running");
  assert.ok(initial.taskId);
  assert.equal(getTaskSnapshot(sessionId, initial.taskId).status, "running");
  assert.equal(getTaskSnapshot("different-session", initial.taskId), null);

  releaseFirstModelTurn({
    tool_calls: [{ id: "background-system-info", type: "function", function: {
      name: "get_system_info",
      arguments: "{}",
    } }],
  });

  let finalSnapshot = initial;
  for (let attempt = 0; attempt < 50 && finalSnapshot.status === "running"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    finalSnapshot = getTaskSnapshot(sessionId, initial.taskId);
  }
  assert.equal(finalSnapshot.status, "done");
  assert.equal(finalSnapshot.finalAnswer, "This PC is running Windows (x64).");
  assert.ok(finalSnapshot.log.some((entry) => entry.type === "action" && entry.action === "get_system_info"));
});

test("device agent continues a pre-created task without changing its pollable id", async () => {
  const sessionId = "precreated-task-session";
  const task = taskStore.createTask(sessionId, "Open Calculator.");
  let executedActions = 0;
  const result = await startTask({
    sessionId,
    instruction: task.instruction,
    existingTask: task,
    executeActionImpl: async (name, args) => {
      executedActions += 1;
      assert.equal(name, "open_app");
      assert.equal(args.app, "calculator");
      return { ok: true, result: { opened: "Calculator", verifiedWindow: true } };
    },
  });

  assert.equal(result.taskId, task.id);
  assert.equal(taskStore.getTask(task.id, sessionId), task);
  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /Opened calculator/i);
  assert.equal(executedActions, 1);
});

test("device agent uses the paired local Ollama model after cloud model failure", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  const originalSend = desktopBridge.sendCommand;
  const localTurns = [
    { content: "", model: "ollama/qwen3:4b", tool_calls: [
      { id: "local-open", type: "function", function: { name: "open_app", arguments: JSON.stringify({ app: "calculator" }) } },
      { id: "local-open-again", type: "function", function: { name: "open_app", arguments: JSON.stringify({ app: "calculator" }) } },
    ] },
    { content: "Calculator opened. Here is a joke.", model: "ollama/qwen3:4b", tool_calls: [] },
  ];
  const requests = [];
  let openCalls = 0;
  desktopBridge.isConnected = () => true;
  desktopBridge.sendCommand = async (...args) => {
    requests.push(args);
    return localTurns.shift();
  };
  t.after(() => {
    desktopBridge.isConnected = originalConnected;
    desktopBridge.sendCommand = originalSend;
  });

  const task = taskStore.createTask("local-ollama-fallback-test", "Open Calculator and tell me the launch succeeded", "owner-local-test");
  const result = await stepLoop(task, {
    invokeModel: async () => { throw new Error("Cloud provider returned 429"); },
    executeActionImpl: async (name, args) => {
      if (name === "open_app" && args.app === "calculator") openCalls += 1;
      return { ok: name === "open_app" && args.app === "calculator" };
    },
  });

  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /Calculator opened.*joke/i);
  assert.equal(requests.length, 2);
  assert.equal(openCalls, 1, "a repeated open_app tool call must reuse the first confirmed launch");
  assert.equal(result.log.filter((entry) => entry.type === "action" && entry.reused === true).length, 1);
  assert.ok(requests.every(([sessionId, action, params, ownerId]) => sessionId === task.sessionId
    && action === "local_model_infer" && Array.isArray(params.messages) && Array.isArray(params.tools)
    && ownerId === "owner-local-test"));
  assert.deepEqual(requests[0][2].tools.map((tool) => tool.function.name), ["open_app"]);
  assert.match(requests[0][2].messages[0].content, /You are SIA/);
  assert.ok(requests[0][2].messages[0].content.length < 4000);
  assert.match(requests[0][2].messages[0].content, /Do not repeat a successful tool call/i);
  assert.doesNotMatch(requests[0][2].messages[0].content, /For requests to find and add the lowest-priced item/);
  assert.deepEqual(requests[1][2].tools, [], "after the app opens, the remaining answer turn no longer offers open_app");
  assert.deepEqual(requests[1][2].messages.map((message) => message.role), ["system", "user"]);
  assert.equal(requests[1][2].messages[1].content, "tell me the launch succeeded");
  for (const request of requests) {
    assert.equal(request[2].messages[0].content.split("SIA TASK PLAYBOOK").length, 2);
  }
});

test("device agent directly handles a supported simple app launch", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  const originalSend = desktopBridge.sendCommand;
  let localRequests = 0;
  desktopBridge.isConnected = () => true;
  desktopBridge.sendCommand = async (_sessionId, action) => {
    assert.equal(action, "local_model_infer");
    localRequests += 1;
    return {
      tool_calls: [{ id: "open-calc", type: "function", function: {
        name: "open_app",
        arguments: JSON.stringify({ app: "calc" }),
      } }],
    };
  };
  t.after(() => {
    desktopBridge.isConnected = originalConnected;
    desktopBridge.sendCommand = originalSend;
  });

  const task = taskStore.createTask("simple-open-app-fallback", "Would you mind opening Calculator?");
  const result = await stepLoop(task, {
    invokeModel: async () => { throw new Error("The direct app route should not request a model."); },
    executeActionImpl: async (name, args) => ({
      ok: name === "open_app" && args.app === "calculator",
      result: { opened: "Calculator", verifiedWindow: true },
    }),
  });

  assert.equal(result.status, "done");
  assert.equal(result.finalAnswer, "Opened Calculator.");
  assert.equal(localRequests, 0, "a simple known app launch does not need model inference");
});

test("device agent reports the saved file path after a screenshot action", async () => {
  const savedPath = "C:\\SIA\\data\\device\\screenshots\\screenshot-123.png";
  const task = taskStore.createTask("screenshot-saved-location", "take screenshot");
  const result = await stepLoop(task, {
    invokeModel: async () => { throw new Error("A simple screenshot should not need model inference."); },
    tryFastDispatchImpl: async () => ({
      matched: true,
      ok: true,
      answer: `Captured screenshot and saved it to ${savedPath}, sir.`,
      steps: [{ action: "take_screenshot", params: {}, result: { ok: true, result: { screenshot: savedPath } } }],
    }),
  });

  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /saved it to C:\\SIA\\data\\device\\screenshots\\screenshot-123\.png/);
});

test("simple-launch completion does not swallow compound app requests", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  const originalSend = desktopBridge.sendCommand;
  desktopBridge.isConnected = () => true;
  desktopBridge.sendCommand = async () => ({
    tool_calls: [{ id: "open-calc", type: "function", function: {
      name: "open_app",
      arguments: JSON.stringify({ app: "calculator" }),
    } }],
  });
  t.after(() => {
    desktopBridge.isConnected = originalConnected;
    desktopBridge.sendCommand = originalSend;
  });

  const task = taskStore.createTask("compound-open-app-fallback", "Open Calculator and tell me a joke");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) throw new Error("Cloud provider unavailable");
      return { content: "Calculator is open. Here is a short joke.", tool_calls: [] };
    },
    executeActionImpl: async () => ({ ok: true, result: { opened: "Calculator" } }),
  });

  assert.equal(result.status, "done", "the compound request still receives its answer step");
  assert.match(result.finalAnswer, /Here is a short joke/i);
  assert.equal(modelCalls, 2);
});

test("model failure after a verified message reports what already succeeded", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  desktopBridge.isConnected = () => false;
  t.after(() => { desktopBridge.isConnected = originalConnected; });

  const task = taskStore.createTask("verified-message-model-failure", "send a WhatsApp message to Anuj: Hello");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return {
        tool_calls: [{ id: "send", type: "function", function: {
          name: "send_whatsapp_message",
          arguments: JSON.stringify({ to: "Anuj", message: "Hello" }),
        } }],
      };
      throw new Error("Provider connection timed out");
    },
    executeActionImpl: async () => ({
      ok: true,
      result: { to: "Anuj", status: "sent", verified: true, method: "Existing WhatsApp Web tab" },
    }),
  });

  assert.equal(result.status, "error", "the final model turn did not arrive");
  assert.match(result.finalAnswer, /Known result: Confirmed the WhatsApp message to Anuj was sent\./);
  assert.match(result.finalAnswer, /model connection failed before I could confirm whether any follow-up steps were needed/i);
});

test("device agent identifies free quota exhaustion and a disconnected local fallback", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  desktopBridge.isConnected = () => false;
  t.after(() => { desktopBridge.isConnected = originalConnected; });

  const task = taskStore.createTask("quota-model-failure", "Open Calculator and tell me a joke");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return {
        tool_calls: [{ id: "open-calculator", type: "function", function: {
          name: "open_app",
          arguments: JSON.stringify({ app: "calculator" }),
        } }],
      };
      throw Object.assign(new Error("Free quota exhausted"), { code: "FREE_DAILY_QUOTA_EXHAUSTED" });
    },
    executeActionImpl: async () => ({ ok: true, result: { opened: "Calculator" } }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /Known result: Opened Calculator\./);
  assert.match(result.finalAnswer, /daily free AI request limit is exhausted/i);
  assert.match(result.finalAnswer, /local PC companion is disconnected/i);
  assert.match(result.finalAnswer, /Check the task history before retrying/i);
});

test("model failure during cart verification tells the user to check before retrying", async (t) => {
  const originalConnected = desktopBridge.isConnected;
  desktopBridge.isConnected = () => false;
  t.after(() => { desktopBridge.isConnected = originalConnected; });

  const task = taskStore.createTask("cart-model-failure", "add Nova headphones to my cart");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return {
        tool_calls: [{ id: "add", type: "function", function: {
          name: "add_to_cart",
          arguments: JSON.stringify({ store: "Shop Example", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 }),
        } }],
      };
      throw new Error("Provider connection timed out");
    },
    executeActionImpl: async () => ({ ok: true, result: { clicked: true } }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /clicked Add to Cart for 1 × Nova headphones/i);
  assert.match(result.finalAnswer, /Check the cart before asking me to retry.*duplicate/i);
});

test("offline fallback leaves explanations, negations and unrecognized compound instructions alone", async () => {
  const actions = [];
  for (const prompt of [
    "Do not lock screen", "How do I capture screen?", "Explain desktop apps",
    "Never clear clipboard", "Tell me how to list running apps", "Show system info and explain the report",
  ]) {
    const task = taskStore.createTask("offline-mentions", prompt);
    assert.equal(await runOfflineHeuristic(task, {
      tryFastDispatchImpl: async () => ({ matched: false }),
      executeActionImpl: async action => actions.push(action),
    }), false, prompt);
  }
  assert.deepEqual(actions, []);
});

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

for (const decision of ["deny", "approve", "failure"]) {
  test("ordered device actions respect approval before subsequent calls: " + decision, async () => {
    const sessionId = "ordered-" + decision;
    const task = taskStore.createTask(sessionId, "Review the current window and then list apps.");
    const actions = [];
    let turns = 0;
    const tool = name => ({ id: name + turns, type: "function", function: { name, arguments: "{}" } });
    const invokeModel = async () => {
      turns++;
      if (turns === 1) return { tool_calls: [tool("lock_workstation"), tool("list_running_apps")] };
      if (turns === 2) return { tool_calls: [tool("list_running_apps")] };
      return { content: "Checked apps.", tool_calls: [] };
    };
    const executeActionImpl = async (name, params, options) => {
      actions.push([name, options.confirmed]);
      if (name === "lock_workstation") {
        if (!options.confirmed) return { needsConfirmation: true, confirmationId: "review" };
        if (decision === "failure") return { ok: false, error: "Companion disconnected" };
      }
      return { ok: true, result: { success: true } };
    };
    await stepLoop(task, { invokeModel, executeActionImpl });
    assert.equal(task.status, "awaiting_confirmation");
    assert.deepEqual(actions, [["lock_workstation", false]]);
    const outcome = await confirmPending({
      sessionId, taskId: task.id, confirmationId: "review", approved: decision !== "deny", invokeModel, executeActionImpl,
    });
    assert.equal(outcome.pendingConfirmation, null);
    if (decision === "approve") {
      assert.equal(outcome.status, "done");
      assert.deepEqual(actions, [["lock_workstation", false], ["lock_workstation", true], ["list_running_apps", false]]);
    } else {
      assert.equal(turns, 1);
      assert.equal(outcome.status, "error");
      assert.match(outcome.finalAnswer, decision === "deny" ? /declined/ : /disconnected/);
      assert.equal(actions.length, decision === "deny" ? 1 : 2);
    }
  });
}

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
  let count = 0;
  const result = await confirmPending({
    sessionId: task.sessionId, taskId: task.id, confirmationId: "confirm-lock", approved: true,
    invokeModel: assert.fail, executeActionImpl: async () => { count++; return { ok: true }; },
  });
  assert.equal(count, 1);
  assert.equal(result.status, "done");
});

test("offline fallback routes close-window requests to the approval-gated window action", async () => {
  const task = taskStore.createTask("offline-close-window-approval", "Close the active window.");
  let received;
  const handled = await runOfflineHeuristic(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    executeActionImpl: async (name, params) => {
      received = { name, params };
      return {
        ok: false,
        needsConfirmation: true,
        confirmationId: "confirm-window-close",
        note: "Closing a window needs approval.",
      };
    },
  });

  assert.equal(handled, true);
  assert.deepEqual(received, { name: "window_control", params: { action: "close" } });
  assert.equal(task.status, "awaiting_confirmation");
  assert.equal(task.pendingConfirmation.action, "window_control");
  assert.deepEqual(task.pendingConfirmation.params, { action: "close" });
});

test("device agent cannot claim success without a completed action", async () => {
  const task = taskStore.createTask("no-action-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir.", tool_calls: [] }),
    executeActionImpl: async () => ({ ok: false, error: "Blocked by the test stub." }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /Blocked by the test stub/i);
});

test("device agent dispatches supported deterministic tasks before calling a model", async () => {
  const task = taskStore.createTask("fast-device-dispatch", "minimize Notepad window");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      throw new Error("A deterministic device action should not need a model call.");
    },
    tryFastDispatchImpl: async (instruction, context) => {
      assert.equal(instruction, "minimize Notepad window");
      assert.equal(context.sessionId, task.sessionId);
      return {
        matched: true,
        ok: true,
        answer: "Minimized Notepad window, sir.",
        steps: [{
          action: "window_control",
          params: { action: "minimize", title: "notepad" },
          result: { success: true, verified: true },
        }],
      };
    },
  });

  assert.equal(modelCalls, 0);
  assert.equal(result.status, "done");
  assert.equal(result.finalAnswer, "Minimized Notepad window, sir.");
  assert.equal(result.log[0].action, "window_control");
  assert.equal(result.log[0].result.ok, true);
});

test("device agent keeps approval-gated requests on the model path", async () => {
  const task = taskStore.createTask("approval-gated-task", "send WhatsApp message to Anuj hello");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    tryFastDispatchImpl: async () => ({ matched: false }),
    invokeModel: async () => {
      modelCalls += 1;
      return { tool_calls: [{
        id: "send-whatsapp",
        type: "function",
        function: { name: "send_whatsapp_message", arguments: JSON.stringify({ to: "Anuj", message: "hello" }) },
      }] };
    },
    executeActionImpl: async () => ({ needsConfirmation: true, confirmationId: "review-send", note: "Review the recipient and message before sending." }),
  });

  assert.equal(modelCalls, 1);
  assert.equal(result.status, "awaiting_confirmation");
  assert.equal(result.pendingConfirmation.action, "send_whatsapp_message");
});

test("device agent relays a useful clarification when no tool call is needed", async () => {
  const task = taskStore.createTask("clarification-test", "open my calendar");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Which calendar should I open: Google Calendar or Outlook?", tool_calls: [] }),
  });

  assert.equal(result.status, "done");
  assert.equal(result.finalAnswer, "Which calendar should I open: Google Calendar or Outlook?");
  assert.doesNotMatch(result.finalAnswer, /completed successfully|done, sir/i);
});

test("device agent answers system facts from verified PC data instead of model arithmetic", async () => {
  const task = taskStore.createTask("verified-system-info", "Check this PC and tell me which operating system it is running.");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return {
        tool_calls: [{ id: "system-info", type: "function", function: {
          name: "get_system_info",
          arguments: "{}",
        } }],
      };
      return { content: "Windows, with 18979 seconds of uptime (about 24 minutes).", tool_calls: [] };
    },
    executeActionImpl: async () => ({ ok: true, result: {
      platform: "Windows",
      architecture: "x64",
      uptimeSeconds: 18_979,
      uptimeFormatted: "5h 16m 19s",
      freeMemMB: 3436,
      totalMemMB: 16025,
      cpuCount: 12,
    } }),
  });

  assert.equal(result.status, "done");
  assert.equal(result.finalAnswer, "This PC is running Windows (x64).");
  assert.doesNotMatch(result.finalAnswer, /uptime|minutes|memory|CPU/i);
});

test("device agent suppresses model claims of success without a confirming tool result", async () => {
  const task = taskStore.createTask("false-success-test", "open calculator");
  const result = await stepLoop(task, {
    invokeModel: async () => ({ content: "Done, sir. Calculator is open.", tool_calls: [] }),
    executeActionImpl: async () => ({ ok: false, error: "Blocked by the test stub." }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /Blocked by the test stub/i);
});

test("device agent does not stream a premature success claim while its tool is still pending", async () => {
  const task = taskStore.createTask("premature-tool-success", "open calculator");
  const streamed = [];
  const result = await stepLoop(task, {
    invokeModel: async () => ({
      content: "Done, sir. Calculator is open.",
      tool_calls: [{ id: "open-calculator", type: "function", function: {
        name: "open_app",
        arguments: JSON.stringify({ app: "calculator" }),
      } }],
    }),
    executeActionImpl: async () => ({ ok: false, error: "Windows could not verify the Calculator window." }),
    onStep: (step) => streamed.push(step),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /could not verify the Calculator window/i);
  assert.doesNotMatch(streamed.map((step) => step.content || "").join("\n"), /Done, sir|Calculator is open/i);
});

for (const prematureReply of ["I opened Calculator.", "The Calculator app is open."]) {
  test(`device agent suppresses the unverified progress claim: ${prematureReply}`, async () => {
    const task = taskStore.createTask("premature-tool-success-" + prematureReply.slice(0, 8), "open calculator");
    const streamed = [];
    const result = await stepLoop(task, {
      invokeModel: async () => ({
        content: prematureReply,
        tool_calls: [{ id: "open-calculator", type: "function", function: {
          name: "open_app",
          arguments: JSON.stringify({ app: "calculator" }),
        } }],
      }),
      executeActionImpl: async () => ({ ok: false, error: "Windows could not verify the Calculator window." }),
      onStep: (step) => streamed.push(step),
    });

    assert.equal(result.status, "error");
    assert.doesNotMatch(streamed.filter((step) => step.type === "progress").map((step) => step.content || "").join("\n"), /Calculator/i);
  });
}

test("device agent rejects local-model claims after a failed read action", async () => {
  const task = taskStore.createTask("failed-read-false-claim", "Check whether Downloads contains SIA_LOCAL_TEST.txt");
  let modelCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => {
      modelCalls += 1;
      if (modelCalls === 1) return {
        tool_calls: [{ id: "read-test-file", type: "function", function: {
          name: "read_file",
          arguments: JSON.stringify({ path: "Downloads/SIA_LOCAL_TEST.txt" }),
        } }],
      };
      return { content: "The file is present in Downloads, but I could not read it." };
    },
    executeActionImpl: async () => ({ ok: false, error: "File access was denied." }),
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /read file failed: File access was denied/i);
  assert.match(result.finalAnswer, /haven't confirmed whether the task completed/i);
  assert.doesNotMatch(result.finalAnswer, /file is present/i);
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

test("device-agent logs omit private tool arguments and error details", async () => {
  const task = taskStore.createTask("private-device-log-test", "open a private link");
  task.requestId = "private-log-request";
  const secretText = "private-message-contents-987";
  const turns = [
    {
      tool_calls: [{
        id: "private-link",
        type: "function",
        function: { name: "open_url", arguments: JSON.stringify({ url: `https://example.test/?token=${secretText}` }) },
      }],
    },
    { content: "I could not complete that action." },
  ];
  const lines = [];
  const originalLog = console.log;
  console.log = (line) => lines.push(String(line));
  let result;
  try {
    result = await stepLoop(task, {
      invokeModel: async () => turns.shift(),
      executeActionImpl: async () => ({ ok: false, error: secretText }),
    });
  } finally {
    console.log = originalLog;
  }

  assert.equal(result.status, "error");
  assert.match(lines.join("\n"), /device_agent\.tool/);
  assert.doesNotMatch(lines.join("\n"), new RegExp(secretText));
  assert.doesNotMatch(lines.join("\n"), /https:\/\/example\.test/);
});

test("lowest-price cart requests do not stream an unverified offer", async () => {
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
  assert.deepEqual(events.slice(0, 2), ["action", "error"]);
  assert.equal(task.log.some((entry) => entry.type === "progress"), false);
  assert.equal(isLowestPriceCartRequest("add headphones to my cart"), false);
});

test("local shopping fallback gets only the tools needed for compare and cart", () => {
  const tools = ["search_web", "open_url", "ui_read_screen", "add_to_cart", "submit_order", "run_script"]
    .map((name) => ({ type: "function", function: { name } }));
  const selected = localToolsForInstruction("place an iPhone 15 Pro Max in my cart for the less price", tools);
  assert.deepEqual(selected.map((tool) => tool.function.name), ["search_web", "open_url", "ui_read_screen", "add_to_cart"]);
});

test("local app requests use only the app-opening tool when paired with a general question", () => {
  const tools = ["open_app", "open_url", "search_web", "ui_read_screen", "read_screen_text", "read_screen_messages", "send_whatsapp_message", "read_whatsapp_messages", "submit_order", "run_command"]
    .map((name) => ({ type: "function", function: { name } }));
  const selected = localToolsForInstruction("Sia, could you please open the calculator for me?", tools);
  assert.deepEqual(selected.map((tool) => tool.function.name), ["open_app"]);
  assert.deepEqual(localToolsForInstruction("Sia, could you pull up the calculator?", tools).map((tool) => tool.function.name), ["open_app"]);
  assert.deepEqual(localToolsForInstruction("open calculator and tell me a joke", tools).map((tool) => tool.function.name), ["open_app"]);
  const screenTask = localToolsForInstruction("open calculator and tell me what is on my screen", tools).map((tool) => tool.function.name);
  assert.ok(screenTask.includes("open_app"));
  assert.ok(screenTask.includes("read_screen_text"));
  assert.ok(!screenTask.includes("run_command"));
  assert.ok(!screenTask.includes("submit_order"));
  const messageTask = localToolsForInstruction("open calculator and send a WhatsApp message to Anuj", tools).map((tool) => tool.function.name);
  assert.ok(messageTask.includes("open_app"));
  assert.ok(messageTask.includes("send_whatsapp_message"));
  assert.ok(messageTask.includes("read_whatsapp_messages"));
  assert.ok(!messageTask.includes("run_command"));
  assert.ok(!messageTask.includes("submit_order"));
  assert.deepEqual(localToolsForInstruction("open calculator, then open notepad and tell me a joke", tools).map((tool) => tool.function.name), ["open_app"]);
  assert.deepEqual(toolsForTaskTurn("open calculator and tell me a joke", tools, new Map()), [tools[0]]);
  assert.deepEqual(toolsForTaskTurn("open calculator and tell me a joke", tools, new Map([["open_app:{\"app\":\"calculator\"}", { ok: true }]])), []);
  assert.equal(answerOnlyFollowup("open calculator and tell me a joke"), "tell me a joke");
  assert.equal(answerOnlyFollowup("open calculator and tell me what is on my screen"), "");
  const answeredTurn = messagesForTaskTurn(
    [{ role: "system", content: "long prompt" }, { role: "user", content: "open calculator and tell me a joke" }],
    "open calculator and tell me a joke",
    new Map([["open_app:{\"app\":\"calculator\"}", { ok: true }]]),
  );
  assert.deepEqual(answeredTurn.map((message) => message.role), ["system", "user"]);
  assert.equal(answeredTurn[1].content, "tell me a joke");
});

test("polite spoken requests receive the focused app, web-search, and WhatsApp tools", () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const tools = Object.keys(ACTIONS).map((name) => ({ type: "function", function: { name } }));

  const appTools = localToolsForInstruction("Would you mind opening Calculator?", tools).map((tool) => tool.function.name);
  assert.deepEqual(appTools, ["open_app"]);

  const searchTools = localToolsForInstruction("Could you search for vegetarian restaurants on Google Maps?", tools).map((tool) => tool.function.name);
  assert.ok(searchTools.includes("search_web"));
  assert.ok(searchTools.includes("ui_read_screen"));
  assert.ok(searchTools.includes("ui_click"));

  const messageTools = localToolsForInstruction("Would you send Anuj a WhatsApp message saying I am running late?", tools).map((tool) => tool.function.name);
  assert.ok(messageTools.includes("send_whatsapp_message"));
  assert.ok(messageTools.includes("read_whatsapp_messages"));
  assert.ok(!messageTools.includes("submit_order"));
});

test("local browser tasks get a focused tool set for sequential actions", () => {
  const tools = ["open_app", "open_url", "search_web", "ui_read_screen", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "verify_action_result", "submit_order", "run_command", "delete_file"]
    .map((name) => ({ type: "function", function: { name } }));
  const selected = localToolsForInstruction("Open Edge and search the web for the current weather in Ulhasnagar.", tools).map((tool) => tool.function.name);
  assert.deepEqual(selected, ["open_app", "open_url", "search_web", "ui_read_screen", "verify_action_result"]);
});

test("local UI tasks can inspect targets and verify the requested interaction", () => {
  const tools = ["ui_read_screen", "verify_action_result", "ui_click", "ground_ui_element", "ui_type", "ui_press_key", "ui_scroll", "run_command"]
    .map((name) => ({ type: "function", function: { name } }));
  const click = localToolsForInstruction("Click the Save button", tools).map((tool) => tool.function.name);
  assert.ok(click.includes("ui_read_screen"));
  assert.ok(click.includes("ground_ui_element"));
  assert.ok(click.includes("verify_action_result"));
  assert.ok(!click.includes("run_command"));
  const typing = localToolsForInstruction("Type my search into the field", tools).map((tool) => tool.function.name);
  assert.ok(typing.includes("ui_read_screen"));
  assert.ok(typing.includes("ui_type"));
  assert.ok(typing.includes("verify_action_result"));
});

test("local settings, camera, and streaming tasks receive the controls needed to finish", () => {
  const tools = ["open_app", "open_url", "search_web", "media_control", "ui_read_screen", "ui_click", "ground_ui_element", "ui_type", "ui_press_key", "verify_action_result"]
    .map((name) => ({ type: "function", function: { name } }));
  const settings = localToolsForInstruction("Enable Bluetooth", tools).map((tool) => tool.function.name);
  assert.ok(settings.includes("open_app"));
  assert.ok(settings.includes("ui_read_screen"));
  assert.ok(settings.includes("ui_click"));
  assert.ok(settings.includes("verify_action_result"));
  assert.ok(!settings.includes("search_web"));
  const camera = localToolsForInstruction("Take a photo with the camera", tools).map((tool) => tool.function.name);
  assert.ok(camera.includes("open_app"));
  assert.ok(camera.includes("ui_read_screen"));
  assert.ok(camera.includes("ui_click"));
  assert.ok(camera.includes("verify_action_result"));
  const streaming = localToolsForInstruction("Play Believer by Imagine Dragons on Spotify", tools).map((tool) => tool.function.name);
  assert.ok(streaming.includes("open_app"));
  assert.ok(streaming.includes("ui_read_screen"));
  assert.ok(streaming.includes("ui_click"));
  assert.ok(streaming.includes("media_control"));
  assert.ok(streaming.includes("verify_action_result"));

  const turnedOnBluetooth = localToolsForInstruction("Turn Bluetooth on", tools).map((tool) => tool.function.name);
  assert.ok(turnedOnBluetooth.includes("open_app"));
  assert.ok(turnedOnBluetooth.includes("ui_read_screen"));
  assert.ok(turnedOnBluetooth.includes("ui_click"));

  const nextTrack = localToolsForInstruction("Play the next track", tools).map((tool) => tool.function.name);
  assert.deepEqual(nextTrack, ["media_control"]);
});

test("local task routing separates screen text and search-field typing from messaging and web search", () => {
  const tools = ["open_url", "search_web", "ui_read_screen", "ui_click", "ui_type", "ui_press_key", "read_screen_text", "read_screen_messages", "send_whatsapp_message", "verify_action_result"]
    .map((name) => ({ type: "function", function: { name } }));
  const screenText = localToolsForInstruction("Read the text on my screen", tools).map((tool) => tool.function.name);
  assert.ok(screenText.includes("read_screen_text"));
  assert.ok(!screenText.includes("read_screen_messages"));
  assert.ok(!screenText.includes("ui_click"));
  assert.ok(!screenText.includes("send_whatsapp_message"));
  const searchTyping = localToolsForInstruction("Type text into the search box", tools).map((tool) => tool.function.name);
  assert.ok(searchTyping.includes("ui_type"));
  assert.ok(searchTyping.includes("ui_read_screen"));
  assert.ok(searchTyping.includes("verify_action_result"));
  assert.ok(!searchTyping.includes("search_web"));
  assert.ok(!searchTyping.includes("open_url"));
  assert.ok(!searchTyping.includes("read_screen_messages"));
  assert.ok(!searchTyping.includes("send_whatsapp_message"));
});

test("local task routing covers natural UI choices, mobile targets, system facts, and notes", () => {
  const tools = [
    "open_app", "mobile_open_app", "mobile_open_url", "mobile_tap", "mobile_type", "mobile_read_screen", "mobile_press_key", "place_call",
    "get_system_info", "lock_workstation", "write_file", "search_web", "open_url", "ui_read_screen",
    "read_screen_text", "verify_action_result", "ui_click", "ground_ui_element", "ui_type", "ui_press_key",
    "ui_scroll", "send_whatsapp_message", "read_whatsapp_messages", "read_screen_messages",
  ].map((name) => ({ type: "function", function: { name } }));

  const lock = localToolsForInstruction("Lock the screen", tools).map((tool) => tool.function.name);
  assert.deepEqual(lock, ["lock_workstation"]);

  const systemInfo = localToolsForInstruction("How much RAM does this PC have?", tools).map((tool) => tool.function.name);
  assert.ok(systemInfo.includes("get_system_info"));
  assert.ok(!systemInfo.includes("search_web"));
  assert.ok(!systemInfo.includes("open_url"));

  const note = localToolsForInstruction("Create a note called ideas.txt with these ideas", tools).map((tool) => tool.function.name);
  assert.ok(note.includes("write_file"));
  assert.ok(!note.includes("search_web"));

  const movePcFile = localToolsForInstruction("Move report.docx to Documents", tools.concat([
    { type: "function", function: { name: "move_file" } },
  ])).map((tool) => tool.function.name);
  assert.ok(movePcFile.includes("open_app"));
  assert.ok(movePcFile.includes("ui_read_screen"));
  assert.ok(movePcFile.includes("ui_click"));
  assert.ok(!movePcFile.includes("move_file"));

  const openDownloadedPdf = localToolsForInstruction("Open the latest PDF in Downloads", tools).map((tool) => tool.function.name);
  assert.ok(openDownloadedPdf.includes("open_app"));
  assert.ok(openDownloadedPdf.includes("ui_read_screen"));

  const chooseResult = localToolsForInstruction("Choose the second result in Chrome", tools).map((tool) => tool.function.name);
  assert.ok(chooseResult.includes("ui_read_screen"));
  assert.ok(chooseResult.includes("ui_click"));
  assert.ok(!chooseResult.includes("ground_ui_element"), "browser coordinates should not be passed to desktop screenshot tools");
  assert.ok(!chooseResult.includes("verify_action_result"), "verify browser tasks by re-reading the active page");
  assert.ok(!chooseResult.includes("search_web"));
  assert.ok(!chooseResult.includes("open_app"));

  const fillForm = localToolsForInstruction("Open the second item and fill in the form with my name", tools).map((tool) => tool.function.name);
  assert.ok(fillForm.includes("ui_click"));
  assert.ok(fillForm.includes("ui_type"));
  assert.ok(!fillForm.includes("open_app"));

  const androidApp = localToolsForInstruction("Open WhatsApp on my Android phone", tools).map((tool) => tool.function.name);
  assert.ok(androidApp.includes("mobile_open_app"));
  assert.ok(!androidApp.includes("open_app"));
  assert.ok(!androidApp.includes("place_call"));

  const phoneSearch = localToolsForInstruction("Search Amazon on my phone", tools).map((tool) => tool.function.name);
  assert.ok(phoneSearch.includes("mobile_open_url"));
  assert.ok(!phoneSearch.includes("open_app"));
  assert.ok(!phoneSearch.includes("search_web"));
  assert.ok(!phoneSearch.includes("ui_read_screen"));

  const readWhatsApp = localToolsForInstruction("Read my latest WhatsApp messages", tools).map((tool) => tool.function.name);
  assert.ok(readWhatsApp.includes("read_whatsapp_messages"));
  assert.ok(!readWhatsApp.includes("send_whatsapp_message"));
  const readPhoneWhatsApp = localToolsForInstruction("Read my latest WhatsApp messages on my Android phone", tools).map((tool) => tool.function.name);
  assert.ok(readPhoneWhatsApp.includes("mobile_read_screen"));
  assert.ok(!readPhoneWhatsApp.includes("read_whatsapp_messages"));
  assert.ok(!readPhoneWhatsApp.includes("send_whatsapp_message"));

  const amazonPhoneCase = localToolsForInstruction("Search Amazon for a phone case", tools).map((tool) => tool.function.name);
  assert.ok(amazonPhoneCase.includes("open_app"));
  assert.ok(amazonPhoneCase.includes("ui_read_screen"));
  assert.ok(!amazonPhoneCase.includes("search_web"));
  assert.ok(!amazonPhoneCase.includes("mobile_open_app"));

  const alarm = localToolsForInstruction("Set an alarm for 7 AM", tools).map((tool) => tool.function.name);
  assert.ok(alarm.includes("open_app"));
  assert.ok(alarm.includes("ui_read_screen"));
  assert.ok(!alarm.includes("search_web"));

  const restaurant = localToolsForInstruction("Book a table on OpenTable", tools).map((tool) => tool.function.name);
  assert.ok(restaurant.includes("search_web"));
  assert.ok(restaurant.includes("open_url"));
  assert.ok(restaurant.includes("ui_click"));
});

test("local system tasks select the requested control instead of unrelated tools", () => {
  const tools = ["open_app", "window_control", "list_running_apps", "media_control", "set_volume", "adjust_volume", "take_screenshot", "lock_workstation", "run_command"]
    .map((name) => ({ type: "function", function: { name } }));
  assert.deepEqual(localToolsForInstruction("Minimize the Calculator window", tools).map((tool) => tool.function.name), ["window_control"]);
  assert.deepEqual(localToolsForInstruction("Show me the active apps", tools).map((tool) => tool.function.name), ["list_running_apps"]);
  assert.deepEqual(localToolsForInstruction("Play Free Fire", tools).map((tool) => tool.function.name), ["open_app"]);
  assert.deepEqual(localToolsForInstruction("Play a song on YouTube", tools).map((tool) => tool.function.name), ["open_app", "media_control"]);
  assert.deepEqual(localToolsForInstruction("Pause the music", tools).map((tool) => tool.function.name), ["media_control"]);
  assert.deepEqual(localToolsForInstruction("Mute the volume", tools).map((tool) => tool.function.name), ["set_volume", "adjust_volume"]);
  assert.ok(!localToolsForInstruction("take a screenshot", tools).some((tool) => tool.function.name === "run_command"));
});

test("general UI fallback can work through a connected app without exposing shell or destructive tools", () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const tools = Object.keys(ACTIONS).map((name) => ({ type: "function", function: { name } }));
  const selected = localToolsForInstruction("Please accomplish this unfamiliar task", tools).map((tool) => tool.function.name);
  for (const needed of ["open_app", "open_url", "search_web", "ui_read_screen", "ui_click", "ui_type", "ui_press_key", "ui_scroll"]) {
    assert.ok(selected.includes(needed), `${needed} should be available for an otherwise unclassified UI task`);
  }
  for (const forbidden of ["run_command", "run_script", "delete_file", "send_whatsapp_message", "submit_order", "system_power"]) {
    assert.ok(!selected.includes(forbidden), `${forbidden} should not be exposed as a generic fallback`);
  }
});

test("UI controls expose an explicit browser or desktop target", () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  for (const name of ["ui_read_screen", "ui_click", "ui_type", "ui_press_key", "ui_scroll"]) {
    assert.deepEqual(ACTIONS[name].params.properties.target.enum, ["browser", "desktop"]);
  }
});

test("Office document and current-browser tasks receive the right UI controls", () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const tools = Object.keys(ACTIONS).map((name) => ({ type: "function", function: { name } }));

  const spreadsheet = localToolsForInstruction("Set up this spreadsheet in Excel", tools).map((tool) => tool.function.name);
  for (const needed of ["open_app", "ui_read_screen", "ui_click", "ui_type", "ui_press_key", "verify_action_result"]) {
    assert.ok(spreadsheet.includes(needed), `${needed} should be available for a native spreadsheet workflow`);
  }

  const tabs = localToolsForInstruction("Organize the tabs I have open", tools).map((tool) => tool.function.name);
  assert.ok(tabs.includes("ui_read_screen"));
  assert.ok(tabs.includes("ui_click"));
  assert.ok(!tabs.includes("open_app"), "the word open in 'tabs I have open' must not become an app-launch request");
  assert.ok(!tabs.includes("ground_ui_element"), "browser page coordinates must not be sent to desktop screenshot tools");
  assert.ok(!tabs.includes("verify_action_result"), "browser workflows verify by re-reading the page");
});

test("relevant custom MCP tools are available for general device tasks", () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const baseTools = Object.keys(ACTIONS).map((name) => ({ type: "function", function: { name } }));
  const homeTool = {
    type: "function",
    function: { name: "sia_mcp_homeassistant.turn_on_light", description: "Turn on a light entity in Home Assistant" },
  };
  const oppositeHomeTool = {
    type: "function",
    function: { name: "sia_mcp_homeassistant.turn_off_light", description: "Turn off a light entity in Home Assistant" },
  };
  const unrelatedTool = {
    type: "function",
    function: { name: "sia_mcp_calendar.search_events", description: "Search calendar events" },
  };
  const selected = localToolsForInstruction("Turn on the lights in my living room", [...baseTools, homeTool, oppositeHomeTool, unrelatedTool]);
  assert.ok(selected.some((tool) => tool.function.name === homeTool.function.name));
  assert.ok(!selected.some((tool) => tool.function.name === oppositeHomeTool.function.name), "opposite smart-home actions should not be exposed");
  assert.ok(!selected.some((tool) => tool.function.name === unrelatedTool.function.name));
});

test("local email and calendar tasks retain only matching integration tools", () => {
  const tools = [
    "open_url", "ui_read_screen", "gmail_search_emails", "gmail_send_email",
    "google_calendar_list_events", "google_calendar_create_event", "drive_search_files", "run_command", "send_whatsapp_message", "place_call", "mobile_open_app",
  ].map((name) => ({ type: "function", function: { name, description: name.replace(/_/g, " ") } }));
  const email = localToolsForInstruction("Search my Gmail for the latest meeting invite", tools).map((tool) => tool.function.name);
  assert.ok(email.includes("gmail_search_emails"));
  assert.ok(!email.includes("gmail_send_email"));
  assert.ok(!email.includes("google_calendar_create_event"));
  assert.ok(!email.includes("drive_search_files"));
  assert.ok(!email.includes("run_command"));
  const calendar = localToolsForInstruction("Check my calendar for today's meetings", tools).map((tool) => tool.function.name);
  assert.ok(calendar.includes("google_calendar_list_events"));
  assert.ok(!calendar.includes("google_calendar_create_event"));
  assert.ok(!calendar.includes("gmail_send_email"));
  assert.ok(!calendar.includes("drive_search_files"));
  const sendEmail = localToolsForInstruction("Send an email to Alex", tools).map((tool) => tool.function.name);
  assert.ok(sendEmail.includes("gmail_send_email"));
  const archiveNewsletter = localToolsForInstruction("Archive the latest newsletter", tools).map((tool) => tool.function.name);
  assert.ok(archiveNewsletter.includes("gmail_search_emails"));
  assert.ok(!archiveNewsletter.includes("gmail_send_email"));
  const schedule = localToolsForInstruction("Schedule a meeting tomorrow", tools).map((tool) => tool.function.name);
  assert.ok(schedule.includes("google_calendar_create_event"));
  const reminder = localToolsForInstruction("Remind me tomorrow to call the dentist", tools).map((tool) => tool.function.name);
  assert.ok(reminder.includes("google_calendar_create_event"));
  assert.ok(!reminder.includes("gmail_send_email"));
  assert.ok(!reminder.includes("place_call"));
  assert.ok(!reminder.includes("mobile_open_app"));
  const emailReminder = localToolsForInstruction("Remind me tomorrow to send an email to Alex", tools).map((tool) => tool.function.name);
  assert.ok(emailReminder.includes("google_calendar_create_event"));
  assert.ok(!emailReminder.includes("gmail_send_email"));
  const whatsappReminder = localToolsForInstruction("Remind me tomorrow to send a WhatsApp message to Anuj", tools).map((tool) => tool.function.name);
  assert.ok(whatsappReminder.includes("google_calendar_create_event"));
  assert.ok(!whatsappReminder.includes("send_whatsapp_message"));
  const combined = localToolsForInstruction("Schedule a meeting tomorrow and email Alex the invite", tools).map((tool) => tool.function.name);
  assert.ok(combined.includes("google_calendar_create_event"));
  assert.ok(combined.includes("gmail_send_email"));
  assert.ok(!combined.includes("run_command"));
});

test("device agent includes price-comparison policy only for shopping tasks", async () => {
  const inspectPrompt = async (instruction) => {
    let systemPrompt = "";
    const result = await startTask({
      sessionId: `prompt-policy-${Date.now()}-${Math.random()}`,
      instruction,
      invokeModel: async ({ messages }) => {
        systemPrompt = messages[0].content;
        return { content: "No action in this prompt check.", tool_calls: [] };
      },
      executeActionImpl: async () => ({ ok: false, error: "No action should run during this test." }),
    });
    assert.equal(result.status, "error");
    return systemPrompt;
  };

  const general = await inspectPrompt("Open Calculator and tell me a short joke.");
  const shopping = await inspectPrompt("Find the cheapest laptop and add it to my cart.");
  for (const prompt of [general, shopping]) {
    assert.match(prompt, /To do:[\s\S]+To ask:[\s\S]+Never do:/);
  }
  assert.doesNotMatch(general, /For requests to find and add the lowest-priced item/);
  assert.match(shopping, /For requests to find and add the lowest-priced item/);
});

test("local non-shopping requests use a compact safety-preserving system message", () => {
  const messages = [
    { role: "system", content: "Long cloud device instructions plus shopping-only policy." },
    { role: "user", content: "Open Calculator and tell me a joke." },
  ];
  const local = localMessagesForInstruction(messages, "open calculator and tell me a joke");
  assert.equal(local[0].role, "system");
  assert.match(local[0].content, /verify their results before claiming success/i);
  assert.match(local[0].content, /explicit approval flow/i);
  assert.doesNotMatch(local[0].content, /shopping-only policy/);
  assert.deepEqual(local[1], messages[1]);
  assert.strictEqual(localMessagesForInstruction(messages, "find the lowest price and add it to my cart"), messages);
});

test("shopping agent compares listings, announces the lowest offer, adds it, and checks the cart", async () => {
  const instruction = "Please find where the lowest price for the exact Nova X 256GB phone is, tell me, and then add it to my cart";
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
          ? [{ name: "Cart: Nova X 256GB black, quantity 1, INR 29,999", role: "Text", x: 500, y: 300 }]
          : screenReads === 1
            ? [
                { name: "Shop Example listing: Nova X phone, 256GB, black, INR 29,999", role: "Text", x: 600, y: 400 },
                { name: "Retail Example listing: Nova X phone, 256GB, black, INR 31,499", role: "Text", x: 600, y: 500 },
              ]
            : productPageElements("Nova X 256GB, black, INR 29,999", 600, 500);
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

test("generic one-word product request can compare, announce, and add the lowest offer", async () => {
  const instruction = "Find the less price for headphones and add it to the cart";
  const task = taskStore.createTask("generic-shopping-flow-test", instruction);
  const call = (id, name, args = {}) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "headphones price compare retailers" })] },
    { tool_calls: [call("results", "ui_read_screen", {})] },
    { tool_calls: [call("open-lowest", "open_url", { url: "https://shop.example/headphones" })] },
    { tool_calls: [call("product", "ui_read_screen", {})] },
    {
      content: "I found the lower price and will add it now.",
      tool_calls: [call("add", "add_to_cart", {
        store: "Shop Example", item: "Nova headphones", quantity: 1,
        buttonText: "Add to Cart", x: 720, y: 640,
      })],
    },
    { tool_calls: [call("cart", "ui_read_screen", {})] },
    { content: "Added one pair of Nova headphones to the cart; the cart shows INR 2,499." },
  ];
  const steps = [];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    onStep: (entry) => steps.push(entry),
    executeActionImpl: async (name, params) => {
      if (name === "search_web") return { ok: true, result: { openedUrl: "https://www.google.com/search?q=headphones" } };
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop Example: Nova headphones INR 2,499", x: 500, y: 300 },
              { name: "Retail Example: Nova headphones INR 2,999", x: 500, y: 400 },
            ]
          : screenReads === 2
            ? productPageElements("Nova headphones INR 2,499", 700, 500)
            : [{ name: "Cart: Nova headphones quantity 1 INR 2,499", x: 500, y: 300 }];
        return { ok: true, result: { visibleElements } };
      }
      if (name === "add_to_cart") return { ok: true, result: { clicked: true, item: params.item } };
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /Added one pair of Nova headphones/);
  const priceUpdate = steps.find((entry) => entry.type === "progress");
  assert.match(priceUpdate.content, /INR 2,499 at Shop Example/);
  assert.match(priceUpdate.content, /lowest of 2 visible comparable listings/);
  const addStep = steps.find((entry) => entry.type === "action" && entry.action === "add_to_cart");
  assert.equal(addStep.result.ok, true, "the verified lowest listing reaches the cart action");
  assert.equal(result.status, "done", "the cart screen confirms the selected product");
  assert.deepEqual(steps.filter((entry) => entry.type === "action").map((entry) => entry.action), [
    "search_web", "ui_read_screen", "open_url", "ui_read_screen", "add_to_cart", "ui_read_screen",
  ]);
});

test("lowest-price shopping matches storage variants when retailer labels insert spaces", async () => {
  const task = taskStore.createTask(
    "shopping-spaced-variant-test",
    "Find the lowest price for Samsung Galaxy S24 256GB Graphite and add it to my cart",
  );
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Samsung Galaxy S24 256GB Graphite price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop.example/s24" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest verified offer: INR 49,999 at Shop Example. I compared the same 256GB Graphite variant at two retailers. Adding it now.",
      tool_calls: [call("add", "add_to_cart", {
        store: "Shop Example", item: "Samsung Galaxy S24 256GB Graphite", buttonText: "Add to Cart", x: 20, y: 30,
      })],
    },
    { tool_calls: [call("cart", "ui_read_screen")] },
    { content: "The Samsung Galaxy S24 256GB Graphite is in the cart." },
  ];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web" || name === "open_url") return { ok: true, result: { openedUrl: params?.url } };
      if (name === "add_to_cart") return { ok: true, result: { clicked: true } };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop Example: Samsung Galaxy S24 256 GB Graphite INR 49,999" },
              { name: "Retail Example: Samsung Galaxy S24 256 GB Graphite INR 52,999" },
            ]
          : screenReads === 2
            ? productPageElements("Samsung Galaxy S24 256 GB Graphite INR 49,999")
            : [{ name: "Cart: Samsung Galaxy S24 256 GB Graphite, quantity 1" }];
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  assert.match(result.finalAnswer, /in the cart/i);
  assert.ok(task.log.some((entry) => entry.type === "progress" && /INR 49,999 at Shop Example/.test(entry.content)));
  assert.ok(task.log.some((entry) => entry.type === "action" && entry.action === "add_to_cart" && entry.result.ok));
});

test("new-product price comparison ignores renewed offers and condition words in query matching", () => {
  const { productIdentityTerms, productLinkedPriceRows } = require("../server/deviceControl/agentLoop");
  const instruction = "Find the lowest price for a new iPhone 15 Pro Max 256GB";
  const terms = productIdentityTerms(instruction);
  assert.deepEqual(terms, ["iphone", "15", "pro", "max", "256gb"]);
  const rows = productLinkedPriceRows({ result: { visibleElements: [
    { name: "Apple iPhone 15 Pro Max 256GB Renewed ₹45,000" },
    { name: "Apple iPhone 15 Pro Max 256GB ₹75,000" },
  ] } }, terms, instruction);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 75000);
});

test("price comparison ignores unavailable stock and conditional card or exchange prices", () => {
  const { productIdentityTerms, productLinkedPriceRows } = require("../server/deviceControl/agentLoop");
  const instruction = "Find the lowest price for a new iPhone 15 Pro Max 256GB";
  const terms = productIdentityTerms(instruction);
  const rows = productLinkedPriceRows({ result: { visibleElements: [
    { name: "Retail A Apple iPhone 15 Pro Max 256GB ₹1,19,999 with HDFC credit card offer" },
    { name: "Retail B Apple iPhone 15 Pro Max 256GB ₹1,09,999 with exchange" },
    { name: "Retail C Apple iPhone 15 Pro Max 256GB ₹1,29,999 currently out of stock" },
    { name: "Retail D Apple iPhone 15 Pro Max 256GB ₹1,34,900" },
  ] } }, terms, instruction);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 134900);
  assert.match(rows[0].name, /Retail D/);
});

test("lowest-price comparison parses Indian rupee digit grouping for iPhone listings", () => {
  const { productIdentityTerms, productLinkedPriceRows } = require("../server/deviceControl/agentLoop");
  const instruction = "Find the lowest price for a new iPhone 15 Pro Max 256GB and add it to my cart";
  const terms = productIdentityTerms(instruction);
  const rows = productLinkedPriceRows({ result: { visibleElements: [
    { name: "Shop A Apple iPhone 15 Pro Max 256GB ₹1,29,999" },
    { name: "Shop B Apple iPhone 15 Pro Max 256 GB INR 1,34,999" },
  ] } }, terms, instruction);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.amount), [129999, 134999]);
  assert.equal(rows.reduce((lowest, row) => row.amount < lowest.amount ? row : lowest).name, "Shop A Apple iPhone 15 Pro Max 256GB ₹1,29,999");
});

test("lowest-price comparison chooses the cheapest visible delivered total", async () => {
  const task = taskStore.createTask("shopping-delivery-fee-test", "Find the lowest price for Nova headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://retail.example/nova" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest verified offer: INR 2,599 at Retail Example including free delivery. I compared the same headphones at two stores. Adding it now.",
      tool_calls: [call("add", "add_to_cart", { store: "Retail Example", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 })],
    },
    { tool_calls: [call("cart", "ui_read_screen")] },
    { content: "Nova headphones are in the cart." },
  ];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web" || name === "open_url") return { ok: true, result: { openedUrl: params?.url } };
      if (name === "add_to_cart") return { ok: true, result: { clicked: true } };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop Example: Nova headphones INR 2,499 delivery INR 199" },
              { name: "Retail Example: Nova headphones INR 2,599 free delivery" },
            ]
          : screenReads === 2
            ? productPageElements("Nova headphones INR 2,599")
            : [{ name: "Cart: Nova headphones quantity 1" }];
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  const progress = task.log.find((entry) => entry.type === "progress");
  assert.match(progress.content, /INR 2,599 at Retail Example including free delivery/);
  assert.doesNotMatch(progress.content, /INR 2,499 at Shop Example/);
});

test("lowest-price shopping refuses an out-of-stock product page even if its cart control looks enabled", async () => {
  const task = taskStore.createTask("shopping-out-of-stock-product-test", "Find the lowest price for new Nova headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop.example/nova" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest price is INR 2,499 at Shop Example; adding it now.",
      tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 })],
    },
    { content: "I could not add the product because it is out of stock." },
  ];
  let screenReads = 0;
  let addCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "add_to_cart") { addCalls += 1; return { ok: true, result: { clicked: true } }; }
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop Example: Nova headphones INR 2,499" },
              { name: "Retail Example: Nova headphones INR 2,799" },
            ]
          : productPageElements("Nova headphones INR 2,499 currently out of stock");
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });
  assert.equal(addCalls, 0);
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /unavailable|out of stock/i);
});

test("lowest-price shopping refuses cart clicks when the open retailer differs from the cheapest offer", async () => {
  const task = taskStore.createTask("shopping-wrong-retailer-test", "Find the lowest price for Nova headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://retail-b.example/nova" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest verified offer: INR 2,499 at Shop A. Adding it now.",
      tool_calls: [call("add", "add_to_cart", { store: "Shop A", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 })],
    },
    { content: "I could not safely add the lowest offer because the correct retailer page was not open." },
  ];
  let addCalls = 0;
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "add_to_cart") { addCalls += 1; return { ok: true, result: { clicked: true } }; }
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop A: Nova headphones INR 2,499" },
              { name: "Retail B: Nova headphones INR 2,999" },
            ]
          : productPageElements("Nova headphones INR 2,999");
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(addCalls, 0, "the cart must not be clicked on a different retailer's product page");
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /open product page and selected store do not match/i);
});

test("lowest-price shopping uses a labeled sale price instead of the MRP", async () => {
  const task = taskStore.createTask("shopping-sale-price-test", "Find the lowest price for Nova headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop-a.example/nova" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest verified offer: INR 24,999 at Shop A. I compared it with Shop B. Adding the sale listing now.",
      tool_calls: [call("add", "add_to_cart", { store: "Shop A", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 })],
    },
    { tool_calls: [call("cart", "ui_read_screen")] },
    { content: "Nova headphones are in the cart at INR 24,999." },
  ];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "add_to_cart") return { ok: true, result: { clicked: true } };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop A: Nova headphones MRP INR 29,999, Now INR 24,999" },
              { name: "Shop B: Nova headphones INR 26,999" },
            ]
          : screenReads === 2
            ? productPageElements("Nova headphones INR 24,999")
            : [{ name: "Cart: Nova headphones quantity 1 INR 24,999" }];
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  const progress = task.log.find((entry) => entry.type === "progress");
  assert.match(progress.content, /INR 24,999 at Shop A/);
  assert.doesNotMatch(progress.content, /INR 29,999/);
});

test("lowest-price shopping refuses ambiguous multiple prices on a listing", async () => {
  const task = taskStore.createTask("shopping-ambiguous-price-test", "Find the lowest price for Nova headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop-a.example/nova" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    { tool_calls: [call("add", "add_to_cart", { store: "Shop A", item: "Nova headphones", buttonText: "Add to Cart", x: 20, y: 30 })] },
    { content: "I could not safely compare the prices, so I did not add the item." },
  ];
  let screenReads = 0;
  let addCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "open_url") return { ok: true, result: { openedUrl: params.url } };
      if (name === "add_to_cart") { addCalls += 1; return { ok: true, result: { clicked: true } }; }
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop A: Nova headphones INR 29,999 INR 24,999" },
              { name: "Shop B: Nova headphones INR 26,999" },
            ]
          : productPageElements("Nova headphones INR 26,999");
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(addCalls, 0);
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /compare at least two visible prices/i);
});

test("shopping preserves USD prices and delivery instead of labeling them INR", async () => {
  const task = taskStore.createTask("shopping-usd-price-test", "Find the lowest price for Sony WH1000 headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Sony WH1000 headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://retail.example/sony" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    {
      content: "Lowest verified offer: USD 92 at Retail Example including free delivery. I compared two listings for the same model.",
      tool_calls: [call("add", "add_to_cart", { store: "Retail Example", item: "Sony WH1000 headphones", buttonText: "Add to Cart", x: 20, y: 30 })],
    },
    { tool_calls: [call("cart", "ui_read_screen")] },
    { content: "Sony WH1000 headphones are in the cart." },
  ];
  let screenReads = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "search_web" || name === "open_url") return { ok: true, result: { openedUrl: params?.url } };
      if (name === "add_to_cart") return { ok: true, result: { clicked: true } };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Shop Example: Sony WH1000 headphones USD $89.99 shipping USD $5.00" },
              { name: "Retail Example: Sony WH1000 headphones USD $92.00 free delivery" },
            ]
          : screenReads === 2
            ? productPageElements("Sony WH1000 headphones USD $92.00")
            : [{ name: "Cart: Sony WH1000 headphones quantity 1" }];
        return { ok: true, result: { visibleElements } };
      }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(result.status, "done");
  const progress = task.log.find((entry) => entry.type === "progress");
  assert.match(progress.content, /USD 92 at Retail Example including free delivery/);
  assert.doesNotMatch(progress.content, /INR/);
});

test("shopping does not rank mixed currencies without a verified conversion", async () => {
  const task = taskStore.createTask("shopping-mixed-currency-test", "Find the lowest price for Sony headphones and add them to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Sony headphones price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Sony headphones", buttonText: "Add to Cart", x: 20, y: 30 })] },
    { content: "These stores use different currencies, so I cannot compare their prices without a verified conversion." },
  ];
  let addCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "ui_read_screen") return { ok: true, result: { visibleElements: [
        { name: "Shop Example: Sony headphones INR 5,000" },
        { name: "Retail Example: Sony headphones USD $45" },
      ] } };
      if (name === "add_to_cart") { addCalls += 1; return { ok: true, result: { clicked: true } }; }
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(addCalls, 0);
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /different currencies/i);
});

test("device agent does not claim a cart add when the cart screen omits the item", async () => {
  const task = taskStore.createTask("shopping-cart-verification-test", "add headphones to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Nova headphones", quantity: 1, buttonText: "Add to Cart", x: 30, y: 40 })] },
    { tool_calls: [call("cart", "ui_read_screen", {})] },
    { content: "Added Nova headphones to your cart." },
  ];
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name) => name === "add_to_cart"
      ? { ok: true, result: { clicked: true } }
      : { ok: true, result: { visibleElements: [{ name: "Shop Example homepage", x: 10, y: 10 }] } },
  });

  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /couldn't verify .* in the cart/i);
  assert.doesNotMatch(result.finalAnswer, /Added Nova headphones/i);
});

test("device agent checks the visible quantity and refuses a duplicate add while verification is pending", async () => {
  const task = taskStore.createTask("shopping-cart-quantity-verification-test", "add Nova headphones to my cart");
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Nova headphones", quantity: 1, buttonText: "Add to Cart", x: 30, y: 40 })] },
    { tool_calls: [call("cart", "ui_read_screen", {})] },
    { tool_calls: [call("retry", "add_to_cart", { store: "Shop Example", item: "Nova headphones", quantity: 1, buttonText: "Add to Cart", x: 30, y: 40 })] },
    { content: "Added Nova headphones to your cart." },
  ];
  let addClicks = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name) => {
      if (name === "add_to_cart") { addClicks += 1; return { ok: true, result: { clicked: true } }; }
      if (name === "ui_read_screen") return { ok: true, result: { visibleElements: [
        { name: "Shopping cart: Nova headphones quantity 2", role: "Text" },
      ] } };
      return { ok: false, error: `Unexpected action ${name}` };
    },
  });

  assert.equal(addClicks, 1, "an unverified first click must not be repeated");
  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /couldn't verify quantity 1 of Nova headphones/i);
  assert.doesNotMatch(result.finalAnswer, /Added Nova headphones/i);
  assert.match(task.log.find((entry) => entry.action === "add_to_cart" && !entry.result?.ok)?.result.error || "", /did not click Add to Cart again/);
});

test("cart verification matches product labels with spacing and punctuation differences", () => {
  const visibleCart = { result: { visibleElements: [{ name: "Shopping basket: Samsung Galaxy S24 256GB Graphite, quantity 1" }] } };
  assert.equal(cartContainsItem(visibleCart, "Samsung Galaxy S24 (256 GB), Graphite"), true);
  assert.equal(cartContainsItem(visibleCart, "Samsung Galaxy S24 (128 GB), Graphite"), false);
  assert.equal(cartContainsItem({ result: { visibleElements: [{ name: "Shopping basket: Samsung Galaxy S24 256GB Graphite, quantity 2" }] } }, "Samsung Galaxy S24 (256 GB), Graphite"), false);
  assert.equal(cartContainsItem({ result: { visibleElements: [{ name: "Shopping basket: Samsung Galaxy S24 256GB Graphite" }] } }, "Samsung Galaxy S24 (256 GB), Graphite"), false);
  assert.equal(cartContainsItem({ result: { visibleElements: [{ name: "Samsung Galaxy S24 256GB" }] } }, "Samsung Galaxy S24 (256 GB)"), false);
});

test("lowest-price shopping refuses to compare different product variants", async () => {
  const instruction = "Find the lowest price for Nova X 256GB black phone and add it to my cart";
  const task = taskStore.createTask("shopping-variant-gate-test", instruction);
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "Nova X 256GB black price" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop.example/nova-x" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    { tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Nova X 256GB black", buttonText: "Add to Cart", x: 20, y: 30 })] },
    { content: "I could not verify a second listing for the exact requested variant, so I did not add it." },
  ];
  let screenReads = 0;
  let addCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name) => {
      if (name === "search_web") return { ok: true, result: {} };
      if (name === "open_url") return { ok: true, result: {} };
      if (name === "ui_read_screen") {
        screenReads += 1;
        const visibleElements = screenReads === 1
          ? [
              { name: "Store A: Nova X 256GB black INR 29,999" },
              { name: "Store B: Nova X 128GB black INR 24,999" },
            ]
          : [{ name: "Nova X 256GB black INR 29,999 Add to Cart" }];
        return { ok: true, result: { visibleElements } };
      }
      if (name === "add_to_cart") addCalls += 1;
      return { ok: true, result: {} };
    },
  });
  assert.equal(addCalls, 0, "a different capacity must not count as a comparable offer");
  assert.ok(task.log.some((entry) => entry.type === "action" && entry.action === "add_to_cart" && !entry.result.ok), "the mismatched offer should be refused with an action error");
});

test("lowest-price shopping refuses to add before comparison, product inspection, and price update", async () => {
  const instruction = "Find the lowest price for headphones and add them to my cart";
  const task = taskStore.createTask("shopping-gate-test", instruction);
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("premature-add", "add_to_cart", { store: "Example Store", item: "Headphones", buttonText: "Add to Cart", x: 20, y: 30 })] },
    { content: "I couldn't add it because I haven't verified a price yet.", tool_calls: [] },
  ];
  let addCalls = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name) => {
      if (name === "add_to_cart") addCalls += 1;
      return { ok: true, result: {} };
    },
  });

  assert.equal(addCalls, 0, "a lowest-price request cannot click Add to Cart before evidence is collected");
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /compare at least two visible prices/i);
});

test("lowest-price shopping does not add until the lowest verified price and store are reported", async () => {
  const instruction = "Find the lowest price for headphones and add them to my cart";
  const task = taskStore.createTask("shopping-report-gate-test", instruction);
  const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const turns = [
    { tool_calls: [call("search", "search_web", { query: "headphones price compare" })] },
    { tool_calls: [call("results", "ui_read_screen")] },
    { tool_calls: [call("open", "open_url", { url: "https://shop.example/headphones" })] },
    { tool_calls: [call("product", "ui_read_screen")] },
    { content: "I found an Add to Cart button and will add it now.", tool_calls: [call("add", "add_to_cart", { store: "Shop Example", item: "Headphones", buttonText: "Add to Cart", x: 20, y: 30 })] },
    { content: "I did not add it because I haven't reported the verified price.", tool_calls: [] },
  ];
  let addCalls = 0;
  let screenRead = 0;
  const result = await stepLoop(task, {
    invokeModel: async () => turns.shift(),
    executeActionImpl: async (name, params) => {
      if (name === "add_to_cart") addCalls += 1;
      if (name === "ui_read_screen") {
        screenRead += 1;
        const label = screenRead === 1
          ? "Shop A INR 2,499; Shop B INR 2,999"
          : "Headphones";
        return { ok: true, result: { visibleElements: screenRead === 1
          ? [{ name: label, x: 20, y: 30 }]
          : productPageElements(label, 20, 30) } };
      }
      return { ok: true, result: { openedUrl: params?.url } };
    },
  });

  assert.equal(addCalls, 0, "the user must see the lowest verified price before the cart click");
  assert.equal(result.status, "error");
  assert.match(task.log.find((entry) => entry.action === "add_to_cart").result.error, /tell you the lowest verified price/i);
});
