const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const WebSocket = require("ws");

const execFileAsync = promisify(execFile);
const projectRoot = path.join(__dirname, "..");
const timeoutMs = 30_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/opt/google/chrome/chrome",
  ].filter(Boolean);
  return candidates.find((candidate) => require("node:fs").existsSync(candidate));
}

class DevToolsClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    socket.on("message", (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result || {});
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params || {});
    });
    socket.on("close", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("Chrome DevTools connection closed."));
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url, { handshakeTimeout: timeoutMs });
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return new DevToolsClient(socket);
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) || new Set();
    listeners.add(listener);
    this.listeners.set(method, listeners);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }), (error) => {
        if (error) {
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Browser evaluation failed.");
    }
    return result.result?.value;
  }

  close() {
    this.socket.terminate();
  }
}

async function waitForPageValue(devtools, expression, description, maxWaitMs = timeoutMs) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const value = await devtools.evaluate(expression);
      if (value) return value;
    } catch (error) {
      if (!/context was destroyed|cannot find context|navigation/i.test(error.message)) throw error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try { await execFileAsync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); }
    catch { child.kill(); }
  } else if (child.pid) {
    try { process.kill(-child.pid, "SIGTERM"); }
    catch { child.kill("SIGTERM"); }
  }
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.exitCode !== null || child.signalCode !== null) {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

async function closeBrowser(devtools) {
  if (!devtools) return;
  let timeout;
  try {
    await Promise.race([
      devtools.send("Browser.close"),
      new Promise((resolve) => { timeout = setTimeout(resolve, 1500); }),
    ]);
  } catch {
    // Closing Chrome can close the DevTools socket before its reply arrives.
  } finally {
    clearTimeout(timeout);
    await devtools.close();
  }
}

async function writeFakeMicrophoneAudio(filePath) {
  const sampleRate = 16_000;
  const durationSeconds = 8;
  const sampleCount = sampleRate * durationSeconds;
  const wav = Buffer.alloc(44 + sampleCount * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    const seconds = index / sampleRate;
    const inSpeechWindow = (seconds >= 0.9 && seconds < 1.8) || (seconds >= 2.45 && seconds < 3.15);
    const sample = inSpeechWindow
      ? Math.round(Math.sin(2 * Math.PI * 440 * seconds) * 5_000)
      : 0;
    wav.writeInt16LE(sample, 44 + index * 2);
  }
  await fs.writeFile(filePath, wav);
}

// Model another tab in the same signed-in chat. The server holds the
// original request until the simulated computer answers.
async function checkBusyChat(devtools, pc, requests, mode) {
  const prior = requests.length;
  const started = await devtools.evaluate(`(async () => {
    const response = await fetch("/api/device/command", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction: "list running apps", background: true,
        conversationId: activeConversationId, clientTurnId: crypto.randomUUID() }),
    });
    return (await response.json()).status;
  })()`);
  const deadline = Date.now() + timeoutMs;
  while (requests.length === prior && Date.now() < deadline) await delay(30);
  if (started !== "running" || requests[prior]?.action !== "list_running_apps") throw new Error("Missing other tab work.");
  await devtools.evaluate(`(() => {
    const original = window.fetch;
    const probe = window.busyProbe = { original, posts: 0, mode: ${JSON.stringify(mode)} };
    window.fetch = async (url, options) => {
      if (options?.method !== "POST" || !/^\\/api\\/(chat\\/|device\\/command|conversations\\/.*\\/edit)/.test(url)) return original(url, options);
      probe.posts++;
      const response = await original(url, options);
      probe.status = response.status;
      probe.code = (await response.clone().json()).code;
      return response;
    };
    if (probe.mode === "device") {
      deviceInstruction.value = "list running apps";
      deviceRunBtn.click();
      return true;
    }
    if (probe.mode === "workflow") {
      workflowSelect.value = "meeting_brief";
      renderWorkflowFields();
      workflowForm.elements.namedItem("title").value = "Weekly review";
      workflowForm.elements.namedItem("notes").value = "Discuss progress";
      workflowForm.requestSubmit();
      return true;
    }
    if (probe.mode === "edit") chatWindow.querySelector(".edit-message-btn").click();
    if (probe.mode === "council") {
      isConsensusModeActive = true;
      pendingAttachedFiles = [{kind: "document", name: "review.txt", rawText: "Meeting notes"}];
    }
    input.value = "What is 123 plus 35?";
    sendBtn.click();
    if (probe.mode === "council") input.value = "Newer request";
    return true;
  })()`);
  await waitForPageValue(devtools, 'busyProbe.code && (chatWorkWatch || (!sendBtn.disabled && !deviceRunBtn.disabled))',
    "a response for the overlapping " + mode + " request");
  const waiting = await devtools.evaluate(`[busyProbe.status === 409 && busyProbe.code === "CHAT_BUSY",
    Boolean(chatWorkWatch), sendBtn.disabled, deviceRunBtn.disabled,
    ![...chatWindow.querySelectorAll(".msg")].some(el => el.textContent.includes("What is 123 plus 35?"))]`);
  if (!waiting.every(Boolean)) throw new Error(mode + " failed [409, watch, send lock, device lock, unsent]: " + JSON.stringify(waiting));
  const label = "Other tab editor " + mode;
  pc.send(JSON.stringify({id: requests[prior].id, ok: true, result: {windows: [{name: label}]}}));
  await waitForPageValue(devtools, '!chatWorkWatch && !historyLoading && !sendBtn.disabled && !deviceRunBtn.disabled',
    "automatic recovery after work in another tab");
  const recovered = await devtools.evaluate(`(async () => {
    window.fetch = busyProbe.original;
    const {messages} = await fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r => r.json());
    const replies = [...chatWindow.querySelectorAll(".msg.assistant")].filter(el => el.textContent.includes(${JSON.stringify(label)}));
    if (busyProbe.mode === "council") {
      isConsensusModeActive = false;
      const button = chatWindow.querySelector(".unsent-draft button");
      if (!button) return false;
      button.click();
      if (input.value !== "Newer request" || pendingAttachedFiles.length) return false;
      input.value = "";
      button.click();
      if (pendingAttachedFiles[0]?.rawText !== "Meeting notes" || chatWindow.querySelector(".unsent-draft")) return false;
      pendingAttachedFiles = [];
      renderFileChips();
    }
    let kept;
    if (busyProbe.mode === "device") {
      kept = deviceInstruction.value === "list running apps" && deviceLog.textContent.includes("didn’t start");
    } else if (busyProbe.mode === "workflow") {
      kept = input.value.includes("Weekly review") && matchingWorkflow()?.id === "meeting_brief";
    } else {
      kept = input.value === "What is 123 plus 35?" && (busyProbe.mode !== "edit" || Boolean(editingMessageId));
    }
    return kept && busyProbe.posts === 1 && replies.length === 1 && messages.at(-1)?.content.includes(${JSON.stringify(label)})
      && !messages.some(m => m.content === "What is 123 plus 35?");
  })()`);
  if (requests.length !== prior + 1 || !recovered) throw new Error(mode + " lost a result, lost a draft or repeated a request.");
  if (mode === "workflow") {
    const edited = await devtools.evaluate(`(() => {
      const original = window.fetch;
      let payload;
      window.fetch = (url, options) => {
        if (url !== "/api/chat/stream") return original(url, options);
        window.fetch = original;
        payload = JSON.parse(options.body);
        if (payload.workflow) return Promise.resolve(Response.json({error: "Stale workflow"}, {status: 400}));
        return original(url, options);
      };
      input.value = "What is 14 times 3?";
      input.dispatchEvent(new Event("input"));
      sendBtn.click();
      return payload?.message === "What is 14 times 3?" && !payload.workflow;
    })()`);
    if (!edited) throw new Error("A changed draft would submit the previous workflow.");
    await waitForPageValue(devtools, '!sendBtn.disabled && chatWindow.querySelector(".msg:last-child .bubble")?.innerText.trim() === "42"',
      "the answer to the edited request");
  }
  await devtools.evaluate('cancelMessageEdit(); deviceInstruction.value = ""; delete window.busyProbe; true');
  console.log("Busy chat recovered the other result once and kept the rejected draft unsent.", { mode });
}

// Use the temporary test server's desktop protocol. The fake PC holds its
// response across a real page reload and never controls the host computer.
async function checkDeviceRecovery(devtools, baseUrl) {
  const pairing = await devtools.evaluate(`fetch("/api/desktop-companion/pair", { method: "POST" }).then(r => r.json())`);
  const endpoint = new URL("/ws/desktop", baseUrl.replace(/^http/, "ws"));
  endpoint.searchParams.set("sessionId", pairing.sessionId);
  endpoint.searchParams.set("pairToken", pairing.pairToken);
  endpoint.searchParams.set("ownerId", pairing.command.split(" ").at(-1));
  const pc = new WebSocket(endpoint, { headers: { "X-SIA-Device-Name": "Browser-Smoke-PC" } });
  const requests = [];
  pc.on("message", raw => {
    const frame = JSON.parse(raw.toString());
    if (frame.action === "local_model_infer") {
      pc.send(JSON.stringify({ id: frame.id, ok: true, result: {
        content: "", model: "ollama/test-model", tool_calls: [{
          id: "review-step", type: "function", function: { name: "window_control", arguments: JSON.stringify({ action: "close" }) },
        }],
      } }));
      return;
    }
    if (frame.action) requests.push(frame);
  });
  try {
    await new Promise((resolve, reject) => {
      pc.once("open", resolve);
      pc.once("error", reject);
    });
    const controlsLocked = await devtools.evaluate(`(() => {
      document.getElementById("device-control-btn").click();
      const button = document.querySelector('[data-action="list running apps"]');
      button.click();
      button.click();
      return button.disabled && document.getElementById("device-mic-btn").disabled;
    })()`);
    if (!controlsLocked) throw new Error("Device shortcuts remained active during dispatch.");
    await waitForPageValue(devtools, 'deviceCurrentTask?.status === "running"', "a running desktop task");
    const deadline = Date.now() + 5000;
    while (!requests.length && Date.now() < deadline) await delay(30);
    if (requests[0]?.action !== "list_running_apps") throw new Error("Missing simulated PC request.");

    await devtools.evaluate('document.getElementById("device-close-btn").click(); true');
    const reloaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Reload timed out.")), timeoutMs);
      devtools.on("Page.loadEventFired", () => { clearTimeout(timer); resolve(); });
    });
    await devtools.send("Page.reload");
    await reloaded;
    await waitForPageValue(devtools, `Boolean(document.getElementById("chat-work-notice")?.offsetHeight
      && document.getElementById("send-btn").disabled)`, "the task recovery notice");
    pc.send(JSON.stringify({ id: requests[0].id, ok: true, result: { windows: [{ name: "Recovery test editor" }] } }));
    await waitForPageValue(devtools, `!document.getElementById("chat-work-notice")
      && !document.getElementById("send-btn").disabled
      && document.getElementById("chat-window").innerText.includes("Recovery test editor")`, "the recovered result");
    const messages = await devtools.evaluate(`[...document.querySelectorAll("#chat-window .msg .bubble")].map(el => el.innerText)`);
    if (requests.length !== 1 || messages.length !== 2 || !/list running apps/i.test(messages[0]) || !messages[1].includes("Recovery test editor")) {
      throw new Error("The task or its saved result was duplicated, misplaced or lost after reload.");
    }
    const timesRestored = await devtools.evaluate(`(async () => {
      const { messages } = await fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r => r.json());
      const clocks = [...document.querySelectorAll("#chat-window .msg time.message-time")];
      return clocks.length === 2 && clocks.every((time, index) => time.dateTime === messages[index].at &&
        time.textContent && time.title && time.getBoundingClientRect().height > 0 && !time.closest(".bubble"));
    })()`);
    if (!timesRestored) throw new Error("Restored chat did not show both saved timestamps.");
    // Simulate a voice finishing before the stream's final event. The final
    // answer must not be read aloud again just because the queue is empty.
    await devtools.evaluate(`(() => {
      window.speechProbe = { calls: [], speakText, enqueueStreamChunk, autoVoiceEnabled };
      autoVoiceEnabled = true;
      setVoiceEngine("browser");
      speakText = text => window.speechProbe.calls.push(text);
      enqueueStreamChunk = text => window.speechProbe.calls.push(text);
      document.getElementById("message-input").value = "Launch my calendar";
      document.getElementById("send-btn").click();
      return true;
    })()`);
    const calls = await waitForPageValue(devtools, `(() => {
      if (document.getElementById("send-btn").disabled || !window.speechProbe.calls.length) return null;
      const saved = window.speechProbe;
      speakText = saved.speakText;
      enqueueStreamChunk = saved.enqueueStreamChunk;
      autoVoiceEnabled = saved.autoVoiceEnabled;
      delete window.speechProbe;
      return saved.calls;
    })()`, "the spoken calendar question");
    if (calls.length !== 1 || !/Which calendar should I open/i.test(calls[0])) {
      throw new Error("A finished sentence was missing or repeated during streaming speech.");
    }
    // A completed action can still have an unsaved transcript. Display the
    // warning separately, and clear it when the health check recovers.
    await devtools.evaluate(`(() => {
      const original = window.fetch;
      window.memoryProbe = { original, requests: 0 };
      window.fetch = (url, options) => {
        if (url === "/api/health") return Promise.resolve(Response.json({ status: "healthy", memoryDatabase: "connecting" }));
        if (url !== "/api/chat/stream") return original(url, options);
        window.memoryProbe.requests++;
        const events = 'event: done\\ndata: {"ok":true,"answer":"Verified action result"}\\n\\n' +
          'event: memory_pending\\ndata: {"pending":true}\\n\\n';
        return Promise.resolve(new Response(events));
      };
      document.getElementById("message-input").value = "Synthetic memory warning";
      document.getElementById("send-btn").click();
      return true;
    })()`);
    await waitForPageValue(devtools, `!document.getElementById("send-btn").disabled
      && document.getElementById("memory-sync-warning").offsetHeight > 0
      && document.getElementById("chat-window").innerText.includes("Verified action result")`, "a sync warning alongside the completed reply");
    const recoveredOnce = await devtools.evaluate(`(async () => {
      const probe = window.memoryProbe;
      window.fetch = probe.original;
      delete window.memoryProbe;
      await updateHiltronTelemetry();
      return probe.requests === 1 && document.getElementById("memory-sync-warning").hidden;
    })()`);
    if (!recoveredOnce) throw new Error("Storage recovery repeated a request or left a stale warning.");
    // Simulate a conflict with another tab, then a dropped browser connection.
    // The original draft should survive the first, and the second must never
    // display a partial result as a completed answer.
    await devtools.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (url !== "/api/chat/stream") return original(url, options);
        window.fetch = original;
        return Promise.resolve(Response.json({ code: "CHAT_BUSY", error: "Busy in another tab" }, { status: 409 }));
      };
      document.getElementById("message-input").value = "Keep my unsent draft";
      document.getElementById("send-btn").click();
      return true;
    })()`);
    await waitForPageValue(devtools, `!document.getElementById("send-btn").disabled
      && document.getElementById("message-input").value === "Keep my unsent draft"
      && !document.getElementById("chat-window").innerText.includes("Keep my unsent draft")`, "a rejected chat draft to be restored");
    await devtools.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (url !== "/api/chat/stream") return original(url, options);
        window.fetch = original;
        return Promise.resolve(new Response('event: token\\ndata: {"content":"Incomplete result"}\\n\\n'));
      };
      document.getElementById("send-btn").click();
      return true;
    })()`);
    await waitForPageValue(devtools, `!document.getElementById("send-btn").disabled
      && document.querySelector("#chat-window .streaming-msg.error")?.innerText.includes("before SIA confirmed")
      && !document.getElementById("chat-window").innerText.includes("Incomplete result")`, "an interrupted stream warning");

    // Drop only the response to a real denial. Check the task in place, with
    // no repeat decision and no command sent to the simulated computer.
    await devtools.evaluate(`(() => {
      document.getElementById("device-control-btn").click();
      document.getElementById("device-instruction").value = "close current window and then open notepad";
      document.getElementById("device-run-btn").click();
      return true;
    })()`);
    await waitForPageValue(devtools, `!document.getElementById("device-confirm-card").hidden
      && deviceCurrentTask?.pendingConfirmation?.action === "window_control"`, "a Device Control approval").catch(async error => {
      const state = await devtools.evaluate(`({
        task: deviceCurrentTask && { status: deviceCurrentTask.status, instruction: deviceCurrentTask.instruction,
          pending: deviceCurrentTask.pendingConfirmation, answer: deviceCurrentTask.finalAnswer },
        panelOpen: !document.getElementById("device-control-panel").hidden,
        runDisabled: document.getElementById("device-run-btn").disabled,
        log: [...document.querySelectorAll("#device-log > *")].slice(-8).map(node => node.innerText),
        desktopRequests: ${JSON.stringify(requests.map(request => request.action))}
      })`);
      throw new Error(error.message + " " + JSON.stringify(state));
    });
    await devtools.evaluate(`(() => {
      window.decisionProbe = { fetch: window.fetch.bind(window), decisions: [], reads: 0 };
      window.fetch = async (url, options) => {
        const probe = window.decisionProbe;
        if (String(url).includes("?review=1")) probe.reads++;
        if (url !== "/api/device/confirm") return probe.fetch(url, options);
        probe.decisions.push(JSON.parse(options.body).approved);
        const response = await probe.fetch(url, options);
        await response.text();
        throw new Error("Simulated dropped decision receipt");
      };
      document.getElementById("device-deny-btn").click();
      document.getElementById("device-deny-btn").click();
      return true;
    })()`);
    const result = await waitForPageValue(devtools, `(() => {
      const probe = window.decisionProbe;
      if (!deviceCurrentTask?.finalAnswer?.includes("declined") || !document.getElementById("device-confirm-card").hidden
        || document.getElementById("device-run-btn").disabled) return null;
      window.fetch = probe.fetch;
      delete window.decisionProbe;
      document.getElementById("device-close-btn").click();
      return { decisions: probe.decisions, reads: probe.reads };
    })()`, "the signed-in chat to recover a lost denial response").catch(async error => {
      const state = await devtools.evaluate(`({
        decisions: window.decisionProbe?.decisions, reads: window.decisionProbe?.reads,
        status: deviceCurrentTask?.status, pending: !document.getElementById("device-confirm-card").hidden,
        runDisabled: document.getElementById("device-run-btn").disabled,
        lastLine: document.getElementById("device-log").lastElementChild?.innerText.slice(-120)
      })`);
      throw new Error(error.message + " " + JSON.stringify(state));
    });
    if (requests.length !== 1 || result.decisions.length !== 1 || result.decisions[0] !== false || result.reads < 1) {
      throw new Error("The approval decision or a desktop action was repeated after reconnection.");
    }

    // Hold the PC response until the real chat displays an elapsed wait.
    // The progress text must never be saved as the answer or run the request again.
    await devtools.evaluate('document.getElementById("message-input").value = "Please open Calculator on my PC."; document.getElementById("send-btn").click(); true');
    await waitForPageValue(devtools, 'Boolean(document.querySelector("#chat-window .msg:last-child .model-name")?.textContent.match(/Waiting for your PC · [1-9][0-9]*s/))', "live PC wait time");
    if (requests.length !== 2 || requests[1].action !== "open_app" || requests[1].params.app !== "calculator") {
      throw new Error("The PC did not receive exactly one Calculator request.");
    }
    pc.send(JSON.stringify({ id: requests[1].id, ok: true, result: { opened: "Calculator", verifiedWindow: true } }));
    await waitForPageValue(devtools, '!document.getElementById("send-btn").disabled && document.getElementById("chat-window").innerText.includes("Opened Calculator")', "an actual reply after waiting");
    const savedAnswer = await devtools.evaluate('(async () => { const {messages} = await fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId)).then(r => r.json()); return messages.at(-1)?.content; })()');
    if (!savedAnswer?.startsWith("Opened Calculator") || savedAnswer.includes("Waiting for") ||
      requests.length !== 2 || await devtools.evaluate('document.getElementById("chat-window").innerText.includes("Waiting for your PC")')) {
      throw new Error("A PC wait leaked into the reply or triggered a duplicate request.");
    }
    await devtools.evaluate('document.getElementById("device-control-btn").click(); true');
    // Lose the command response and the first transcript read. Only the
    // original simulated PC task may run, even though there was an earlier
    // task with the same wording in this chat.
    await devtools.evaluate(`(() => {
      const original = window.fetch;
      const probe = window.deviceDrop = { sends: 0, reads: 0, original };
      window.fetch = async (url, options) => {
        if (url === "/api/device/command") {
          probe.sends++;
          const response = await original(url, options);
          await response.text();
          probe.saved = response.ok;
          throw new Error("Dropped device reply");
        }
        if (typeof url === "string" && url.startsWith("/api/history?") && !url.includes("activity=")) {
          if (++probe.reads === 1) throw new Error("First transcript read failed");
        }
        return original(url, options);
      };
      deviceInstruction.value = "list running apps";
      deviceRunBtn.click();
      return true;
    })()`);
    const retryDeadline = Date.now() + timeoutMs;
    while (requests.length < 3 && Date.now() < retryDeadline) await delay(30);
    if (requests[2]?.action !== "list_running_apps") throw new Error("Missing second simulated inventory request.");
    pc.send(JSON.stringify({id: requests[2].id, ok: true, result: {windows: [{name: "Recovered second editor"}]}}));
    await waitForPageValue(devtools, `deviceDrop.saved && !chatWorkWatch && !historyLoading
      && deviceLog.innerText.includes("Recovered second editor") && !deviceRunBtn.disabled && !sendBtn.disabled`,
      "the saved device result after a brief outage");
    const recovered = await devtools.evaluate(`(() => {
      window.fetch = deviceDrop.original;
      return deviceDrop.sends === 1 && deviceDrop.reads === 2 && !deviceInstruction.value
        && !deviceLog.innerText.includes("Recovery test editor")
        && chatWindow.querySelector(".msg:last-child .bubble")?.textContent.includes("Recovered second editor");
    })()`);
    if (requests.length !== 3 || !recovered) throw new Error("Repeated, reordered or mismatched device result.");
    console.log("Device Control recovered automatically after a dropped reply and a failed history read. No repeated PC action.");
    // Lose the task ID or the status channel after a real background task
    // starts, leaving the chat and simulated device connection intact.
    for (const [code, expectedReads] of [[404, 1], [503, 3], ["missing ID", 0]]) {
      const prior = requests.length;
      const label = "Saved inventory " + code;
      await devtools.evaluate(`(() => {
        const original = window.fetch;
        const probe = window.statusDrop = { original, sends: 0, reads: 0 };
        window.fetch = async (url, options) => {
          if (url === "/api/device/command") {
            probe.sends++;
            const response = await original(url, options);
            const data = await response.clone().json();
            if (data.status === "running") probe.path = "/api/device/task/" + data.taskId;
            if (probe.path && ${expectedReads === 0}) return Response.json({status: "running"});
            return response;
          }
          if (probe.path && url === probe.path) {
            probe.reads++;
            return Response.json({error: "Simulated status outage"}, {status: ${Number(code) || 503}});
          }
          return original(url, options);
        };
        deviceInstruction.value = "list running apps";
        deviceRunBtn.click();
        return true;
      })()`);
      await waitForPageValue(devtools, expectedReads ? "statusDrop.reads > 0" : "statusDrop.path && Boolean(chatWorkWatch)",
        "an acknowledged background task");
      if (requests[prior]?.action !== "list_running_apps") throw new Error("Missing background inventory request");
      pc.send(JSON.stringify({id: requests[prior].id, ok: true, result: {windows: [{name: label}]}}));
      await waitForPageValue(devtools, `!deviceRunBtn.disabled || statusDrop.reads > ${expectedReads}`, "status recovery");
      const result = await devtools.evaluate(`(() => {
        window.fetch = statusDrop.original;
        const replies = [...chatWindow.querySelectorAll(".msg.assistant")].filter(el => el.innerText.includes(${JSON.stringify(label)}));
        return [statusDrop.sends, statusDrop.reads, deviceLog.innerText.includes(${JSON.stringify(label)}),
          replies.length, !sendBtn.disabled && !deviceRunBtn.disabled && !deviceInstruction.value];
      })()`);
      if (requests.length !== prior + 1 || JSON.stringify(result) !== JSON.stringify([1, expectedReads, true, 1, true])) {
        throw new Error("Status " + code + " lost or repeated a device result: " + JSON.stringify(result));
      }
      console.log("Recovered the exact saved result once.", { scenario: code, statusReads: expectedReads });
    }
    for (const mode of ["stream", "council", "device", "edit", "workflow"]) {
      await checkBusyChat(devtools, pc, requests, mode);
    }
    const editIsolation = await devtools.evaluate(`(() => {
      const edit = chatWindow.querySelector(".edit-message-btn");
      input.value = "Keep my current draft";
      pendingAttachedFiles = [{ kind: "document", name: "private.txt", rawText: "Unsent" }];
      edit.click();
      if (!editingMessageId || pendingAttachedFiles.length || input.value === "Keep my current draft") return false;
      edit.click();
      chatWindow.querySelector(".unsent-draft button")?.click();
      const kept = input.value === "Keep my current draft" && pendingAttachedFiles[0]?.rawText === "Unsent";
      input.value = "";
      pendingAttachedFiles = [];
      renderFileChips();
      return kept && !editingMessageId;
    })()`);
    if (!editIsolation) throw new Error("An edit consumed the unrelated draft or its attachments.");
    console.log("Editing another message kept the draft and its attachment separate.");
    await waitForPageValue(devtools, 'desktopPairTarget.textContent.includes("Browser-Smoke-PC") && !desktopPairBtn.disabled', "the connected PC name");
    await devtools.evaluate("desktopPairBtn.click(); true");
    await waitForPageValue(devtools, 'desktopPairStatus.querySelector("code") && !desktopPairCopy.hidden ? true : null', "the second PC command");
    const kept = await devtools.evaluate(`(async () => {
      await refreshDesktopPairStatus();
      return Boolean(desktopPairStatus.querySelector("code")) && desktopPairTarget.textContent.includes("Browser-Smoke-PC")
        && !desktopPairStatus.hidden && !desktopPairCopy.hidden;
    })()`);
    if (!kept) throw new Error("The existing computer hid the second PC pairing command");
    await devtools.evaluate("closeDevicePanel(); true");
  } finally {
    pc.close();
  }
}

async function mockReadyMediaHandoff(devtools, voiceState = null) {
  const image = Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64").toString("base64");
  const json = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
  devtools.on("Fetch.requestPaused", ({ requestId, request }) => {
    const url = new URL(request.url);
    let response;
    if (url.pathname === "/api/voice/transcribe" && voiceState) {
      voiceState.transcriptionRequests.push({
        method: request.method,
        contentType: request.headers?.["Content-Type"] || request.headers?.["content-type"] || "",
        hasPostData: request.hasPostData === true,
      });
      response = {
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: json({ text: voiceState.transcript || "open calculator" }),
      };
    } else if (url.pathname === "/api/device/command") {
      let payload = {};
      try { payload = JSON.parse(request.postData || "{}"); } catch { }
      if (payload.instruction === "open calculator" && voiceState) {
        voiceState.deviceInstructions.push(payload.instruction);
        response = {
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: json({
            status: "done",
            taskId: "smoke-voice-task",
            finalAnswer: "Opened Calculator, voice smoke test.",
            log: [{ type: "final", content: "Opened Calculator, voice smoke test." }],
          }),
        };
      } else {
        response = {
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: json({
            status: "done",
            finalAnswer: "The test image is ready in SIA Media Studio.",
            mediaIntent: {
              kind: "image", action: "generate", prompt: "SMOKE TEST RED PANDA",
              ready: true, generated: true, free: true, taskId: "590c5bd6-5c20-4b22-b5ef-67bc426abbca",
            },
          }),
        };
      }
    } else if (url.pathname === "/api/media/config") {
      response = {
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: json({ configured: true, provider: "Pollinations free", freeMode: true }),
      };
    } else if (url.pathname === "/api/media/tasks/590c5bd6-5c20-4b22-b5ef-67bc426abbca/download") {
      response = {
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "image/gif" }],
        body: image,
      };
    }
    const command = response
      ? devtools.send("Fetch.fulfillRequest", { requestId, ...response })
      : devtools.send("Fetch.continueRequest", { requestId });
    command.catch(() => {});
  });
  await devtools.send("Fetch.enable", {
    patterns: [
      { urlPattern: "*://*/api/device/command*", requestStage: "Request" },
      ...(voiceState ? [{ urlPattern: "*://*/api/voice/transcribe*", requestStage: "Request" }] : []),
      { urlPattern: "*://*/api/media/config*", requestStage: "Request" },
      { urlPattern: "*://*/api/media/tasks/590c5bd6-5c20-4b22-b5ef-67bc426abbca/download*", requestStage: "Request" },
    ],
  });
}

async function removeScratchDirectory(directory) {
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 1000 });
}

async function main() {
  const companion = process.argv.includes("--companion") ? require("./smokeCompanion") : null;
  const workflowSmoke = process.argv.includes("--workflows");
  const accountSmoke = process.argv.includes("--accounts");
  const ownerPc = process.argv.includes("--owner-pc");
  const ownerSmoke = ownerPc || process.argv.includes("--owner");
  const pcVoice = process.argv.includes("--pc-voice");
  if (companion && pcVoice && !process.argv.includes("--site-search")) {
    throw new Error("The voice companion check requires --site-search.");
  }
  const chromePath = findChrome();
  if (!chromePath) throw new Error("Chrome was not found. Set CHROME_PATH to the browser executable.");

  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sia-browser-smoke-"));
  const dataDir = path.join(scratchRoot, "data");
  const profileDir = path.join(scratchRoot, "chrome-profile");
  const fakeMicrophonePath = path.join(scratchRoot, "fake-microphone.wav");
  await fs.mkdir(dataDir, { recursive: true });
  if (ownerSmoke) {
    await fs.mkdir(path.join(dataDir, "accounts"));
    await fs.writeFile(path.join(dataDir, "accounts", "owner.json"), JSON.stringify({
      clientId: "123456789-fixture.apps.googleusercontent.com", subject: "selected", sessions: [],
      invite: { email: "invited@example.test", clientId: "123456789-fixture.apps.googleusercontent.com",
        subject: null, sessions: [], chatId: require("node:crypto").randomUUID() },
    }));
  }
  if (ownerPc) await require("./smokePcVoice").writeSpeechFixture(fakeMicrophonePath, "Show system information");
  else if (pcVoice) await require("./smokePcVoice").writeSpeechFixture(fakeMicrophonePath);
  else await writeFakeMicrophoneAudio(fakeMicrophonePath);
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const server = spawn(process.execPath, [
    ...(accountSmoke || ownerSmoke ? ["--require", path.join(projectRoot, "tests", "helpers", "googleAccounts.cjs")] : []),
    ...(workflowSmoke ? ["--require", path.join(projectRoot, "tests", "helpers", "workflowProvider.cjs")] : []),
    path.join(projectRoot, "server", "index.js"),
    ...(ownerSmoke ? [] : ["--local-accounts"]),
  ], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      SIA_PASSWORD: "browser-smoke-only-password",
      SESSION_SECRET: "browser-smoke-only-session-secret",
      OPENROUTER_API_KEY: "",
      ELEVENLABS_API_KEY: "",
      ELEVENLABS_VOICE_ID: "",
      SIA_MEDIA_PROVIDER: "runway",
      RUNWAYML_API_SECRET: "",
      NEON_DATABASE_URL: "",
      DATABASE_URL: "",
      ANDROID_PAIR_TOKEN: "browser-smoke-only-pair-token",
      SIA_DATA_DIR: dataDir,
      RAILWAY_VOLUME_MOUNT_PATH: dataDir,
      RAILWAY_SERVICE_ID: "isolated-browser-test",
      SIA_FREE_ONLY: "true",
    },
    stdio: "ignore",
  });
  let chrome;
  let devtools;
  const browserErrors = { exceptions: [], consoleErrors: [], failedRequests: [], badResponses: [] };
  try {
    let ready = false;
    const serverDeadline = Date.now() + timeoutMs;
    while (Date.now() < serverDeadline && !ready) {
      if (server.exitCode !== null) throw new Error(`SIA server exited before startup (code ${server.exitCode}).`);
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        ready = response.ok;
      } catch { await delay(100); }
    }
    if (!ready) throw new Error("SIA server did not become healthy in time.");

    const extensionDir = companion && await companion.prepare(scratchRoot, baseUrl);
    chrome = spawn(chromePath, [
      "--headless=new",
      ...(extensionDir ? [`--load-extension=${extensionDir}`, "--mute-audio"] : ["--no-sandbox"]),
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${fakeMicrophonePath}`,
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ], { stdio: "ignore", detached: process.platform !== "win32" });

    const activePortFile = path.join(profileDir, "DevToolsActivePort");
    let devtoolsPort;
    const chromeDeadline = Date.now() + timeoutMs;
    while (Date.now() < chromeDeadline && !devtoolsPort) {
      // Edge can hand the isolated profile to a child process and exit 0.
      // The profile's own port file remains authoritative in that case.
      if (chrome.exitCode !== null && chrome.exitCode !== 0) throw new Error(`Browser exited before starting (code ${chrome.exitCode}).`);
      try { devtoolsPort = Number((await fs.readFile(activePortFile, "utf8")).split(/\r?\n/)[0]); }
      catch { await delay(100); }
    }
    if (!devtoolsPort) throw new Error("Chrome DevTools did not start in time.");

    let target;
    const targetDeadline = Date.now() + timeoutMs;
    while (Date.now() < targetDeadline && !target) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
        target = targets.find((item) => item.type === "page");
      } catch { await delay(100); }
    }
    if (!target?.webSocketDebuggerUrl) throw new Error("Chrome did not expose a page for the browser check.");

    devtools = await DevToolsClient.connect(target.webSocketDebuggerUrl);
    devtools.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
      browserErrors.exceptions.push(exceptionDetails?.exception?.description || exceptionDetails?.text || "Uncaught browser exception");
    });
    devtools.on("Runtime.consoleAPICalled", ({ type, args }) => {
      if (type === "error") browserErrors.consoleErrors.push(args.map((arg) => arg.value || arg.description || "").join(" "));
    });
    const requests = new Map();
    devtools.on("Network.requestWillBeSent", ({ requestId, type, request }) => {
      const route = request.url.startsWith(baseUrl + "/") ? new URL(request.url).pathname : "external";
      requests.set(requestId, { type, route });
    });
    devtools.on("Network.loadingFinished", ({ requestId }) => requests.delete(requestId));
    devtools.on("Network.loadingFailed", ({ requestId, errorText }) => {
      const request = requests.get(requestId);
      if (request?.type !== "WebSocket") browserErrors.failedRequests.push({ ...request, errorText });
      requests.delete(requestId);
    });
    devtools.on("Network.responseReceived", ({ response, type }) => {
      const sameOrigin = response.url.startsWith(baseUrl);
      const isAsset = ["Document", "Stylesheet", "Script", "Font", "Image"].includes(type);
      if (sameOrigin && response.status >= 500 || sameOrigin && isAsset && response.status >= 400) {
        browserErrors.badResponses.push(`${response.status} ${response.url}`);
      }
    });

    await Promise.all([
      devtools.send("Page.enable"),
      devtools.send("Runtime.enable"),
      devtools.send("Network.enable"),
      devtools.send("Log.enable"),
    ]);
    if (ownerSmoke) {
      const promoteFixture = async () => {
        const file = path.join(dataDir, "accounts", "owner.json");
        const record = JSON.parse(await fs.readFile(file, "utf8"));
        if (record.invite.email !== "invited@example.test") throw new Error("Missing test invitation.");
        record.invite.role = "owner";
        record.invite.sessions = [];
        await fs.writeFile(file, JSON.stringify(record));
      };
      await require("./smokeOwner")(devtools, baseUrl, waitForPageValue, ownerPc
        ? () => require("./smokeOwnerPc")(devtools, baseUrl, dataDir, waitForPageValue, stopProcess)
        : undefined, promoteFixture);
      if (browserErrors.exceptions.length) throw new Error("Browser exception in owner flow.");
      return;
    }
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SIA page did not finish loading.")), timeoutMs);
      devtools.on("Page.loadEventFired", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await devtools.send("Page.navigate", { url: baseUrl });
    await loaded;

    await waitForPageValue(devtools, `document.readyState === "complete" &&
      document.body.dataset.view === "login" && Boolean(document.getElementById("member-form")?.onsubmit)`, "sign-in page");
    if (await devtools.evaluate(`Boolean(document.querySelector("#message-input, #device-control-btn, #app-root") ||
        performance.getEntriesByType("resource").some(entry =>
          /\\/(app\\.js|api\\/(models|conversations|history|desktop-companion|device|voice))/.test(entry.name)))`)) {
      throw new Error("The signed-out browser loaded owner controls or made a workspace request.");
    }
    const stallPairing = companion && process.argv.includes("--stall-pairing");
    let pairResponses = 0;
    if (stallPairing) {
      // Hold only the first successful pairing response from the disposable
      // server. The extension must recover without a user click or a reload.
      devtools.on("Fetch.requestPaused", event => {
        if (event.responseStatusCode === 200 && ++pairResponses === 1) return;
        devtools.send("Fetch.continueRequest", { requestId: event.requestId }).catch(error => {
          browserErrors.exceptions.push(error.message);
        });
      });
      await devtools.send("Fetch.enable", { patterns: [
        { urlPattern: baseUrl + "/api/browser-companion/pair", requestStage: "Response" },
      ] });
    }
    await devtools.evaluate(`(() => {
      document.getElementById("owner-mode").click();
      const field = document.getElementById("login-password");
      field.value = "browser-smoke-only-password";
      document.getElementById("login-form").requestSubmit();
      return true;
    })()`);
    await waitForPageValue(devtools, `document.getElementById("accounts-btn")?.hidden === false &&
        Boolean(document.getElementById("message-input")) && typeof setVoiceEngine === "function"`, "the authenticated chat screen");
    await devtools.evaluate(`setVoiceEngine("browser"); true`);

    if (process.argv.includes("--long-history")) {
      const browserInfo = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/version`)).json();
      const browserDevtools = await DevToolsClient.connect(browserInfo.webSocketDebuggerUrl);
      let secondTargetId;
      let secondTab;
      try {
        ({ targetId: secondTargetId } = await browserDevtools.send("Target.createTarget", { url: baseUrl }));
        const targetDeadline = Date.now() + timeoutMs;
        let secondTarget;
        while (Date.now() < targetDeadline && !secondTarget) {
          const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
          secondTarget = targets.find(item => item.id === secondTargetId && item.type === "page");
          if (!secondTarget) await delay(100);
        }
        if (!secondTarget?.webSocketDebuggerUrl) throw new Error("Chrome did not expose the second history-test tab.");
        secondTab = await DevToolsClient.connect(secondTarget.webSocketDebuggerUrl);
        await Promise.all([secondTab.send("Page.enable"), secondTab.send("Runtime.enable")]);
        await waitForPageValue(secondTab, `document.getElementById("accounts-btn")?.hidden === false &&
            Boolean(document.getElementById("message-input")) && typeof setVoiceEngine === "function" &&
            typeof historyLoadToken !== "undefined" && historyLoadToken > 0 && !historyLoading`,
          "the second authenticated history-test tab");
        await require("./smokeHistory")(devtools, dataDir, waitForPageValue, secondTab);
      } finally {
        secondTab?.close();
        if (secondTargetId) await browserDevtools.send("Target.closeTarget", { targetId: secondTargetId }).catch(() => {});
        browserDevtools.close();
      }
      if (browserErrors.exceptions.length || browserErrors.consoleErrors.length || browserErrors.badResponses.length) {
        throw new Error("History browser errors: " + JSON.stringify(browserErrors));
      }
      return;
    }

    if (companion) {
      if (stallPairing) {
        await devtools.evaluate('window.originalPairingPage = true; true');
        await waitForPageValue(devtools, 'fetch("/api/browser-companion/status").then(r=>r.json()).then(x=>x.connected)',
          "automatic recovery from stalled pairing", 30000);
        await devtools.send("Fetch.disable");
        if (pairResponses !== 2 || !await devtools.evaluate("window.originalPairingPage === true")) {
          throw new Error("Expected one stalled response, one repair and no page reload. Responses: " + pairResponses);
        }
        console.log("Recovered a stalled pairing response with one retry and no page reload.");
      }
      const pc = process.argv.includes("--mixed-task")
        ? await require("./smokeOwnerPc").startReadOnlyPc(devtools, baseUrl, dataDir) : null;
      try {
        if (pc) await waitForPageValue(devtools,
          'fetch("/api/desktop-companion/status").then(r=>r.json()).then(x=>x.connected)', "read-only PC");
        await companion.check(devtools, waitForPageValue, target.id, pcVoice ? baseUrl : null);
      } finally { if (pc) await stopProcess(pc); }
      if (browserErrors.exceptions.length || browserErrors.consoleErrors.length || browserErrors.badResponses.length) {
        throw new Error("Companion browser errors: " + JSON.stringify(browserErrors));
      }
      return;
    }

    if (accountSmoke) {
      await require("./smokeAccounts")(devtools, baseUrl);
      if (browserErrors.exceptions.length || browserErrors.consoleErrors.length || browserErrors.badResponses.length) {
        throw new Error("Account UI error: " + JSON.stringify(browserErrors));
      }
      return;
    }

    if (pcVoice) {
      await require("./smokePcVoice").checkPcVoice(devtools, waitForPageValue, baseUrl);
      if (Object.values(browserErrors).some(errors => errors.length)) {
        throw new Error("PC dictation browser errors: " + JSON.stringify(browserErrors));
      }
      return;
    }

    if (workflowSmoke) {
      try {
        await require("./smokeWorkflows")(devtools, waitForPageValue, baseUrl);
      } catch (error) {
        throw new Error(error.message + " Browser diagnostics: " + JSON.stringify(browserErrors));
      }
      if (browserErrors.exceptions.length || browserErrors.consoleErrors.length || browserErrors.badResponses.length) {
        throw new Error("Workflow browser errors: " + JSON.stringify(browserErrors));
      }
      console.log("All five browser workflows passed with simulated model and companion responses.");
      return;
    }

    await devtools.evaluate(`document.getElementById("new-chat-btn").click(); true`);
    const created = await waitForPageValue(devtools, `(() => {
      const row = document.querySelector("#chat-history-items .chat-history-row [data-conversation-id]");
      return row ? { id: row.dataset.conversationId, title: row.textContent } : null;
    })()`, "a newly created chat");
    if (!created.id) throw new Error("SIA did not create a chat from the new-chat button.");

    const updateSafe = await devtools.evaluate(`(() => {
      const field = document.getElementById("message-input");
      const notice = document.getElementById("client-update-notice");
      const script = document.querySelector('script[src^="app.js?v="]');
      const original = field.value;
      field.value = "Keep this unfinished draft.";
      showClientUpdate("99.0.0");
      const visible = !notice.hidden && notice.offsetHeight > 0;
      showClientUpdate(new URL(script.src).searchParams.get("v"));
      const kept = field.value === "Keep this unfinished draft.";
      const guarded = !window.dispatchEvent(new Event("beforeunload", {cancelable: true}));
      field.value = original;
      return visible && notice.hidden && kept && guarded;
    })()`);
    if (!updateSafe) throw new Error("An unsent draft must survive the update notice and request a warning before leaving.");
    console.log("App update notice passed with an unsent draft.");

    await devtools.evaluate(`(() => {
      input.value = "Unsent text for the first chat";
      newChatBtn.click();
      return true;
    })()`);
    const second = await waitForPageValue(devtools, `!newChatBtn.disabled && activeConversationId !== ${JSON.stringify(created.id)} && activeConversationId`, "the second chat");
    const draftCheck = await devtools.evaluate(`(async () => {
      const first = ${JSON.stringify(created.id)};
      const second = ${JSON.stringify(second)};
      if (input.value) return "first draft crossed into the new chat";
      input.value = "Unsent text for the second chat";
      pendingAttachedFiles = [{ kind: "document", name: "local.txt", rawText: "Second chat only" }];
      renderFileChips();
      keepUnsentDraft("Held for review", [{ kind: "document", name: "held.txt", rawText: "Earlier attachment" }]);
      await selectConversation(first);
      if (pendingAttachedFiles.length || chatWindow.querySelector(".unsent-draft")) return "attachment crossed chats";
      if (input.value !== "Unsent text for the first chat") return "first draft lost on switch";
      await selectConversation(second);
      if (input.value !== "Unsent text for the second chat") return "second draft lost on switch";
      if (pendingAttachedFiles[0]?.rawText !== "Second chat only") return "attachment lost on switch";
      const restore = chatWindow.querySelector(".unsent-draft button");
      if (!restore) return "unsent review lost on switch";
      restore.click();
      if (input.value !== "Unsent text for the second chat") return "restore overwrote the active draft";
      input.value = "";
      pendingAttachedFiles = [];
      renderFileChips();
      restore.click();
      if (input.value !== "Held for review" || pendingAttachedFiles[0]?.rawText !== "Earlier attachment") return "unsent file lost on switch";
      // Simulate a deletion from another tab while the second chat is visible.
      const marker = addUserMessage("Only visible in the second chat");
      const removed = await fetch("/api/conversations/" + encodeURIComponent(second), {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true })
      });
      if (!removed.ok) return "second chat was not deleted";
      await refreshConversationList();
      if (activeConversationId !== first || marker.isConnected || input.value !== "Unsent text for the first chat") {
        return "deleted chat left stale content or replaced another draft";
      }
      input.value = "";
      if (pendingAttachedFiles.length || !window.dispatchEvent(new Event("beforeunload", {cancelable: true}))) return "deleted draft still active";
      return "ok";
    })()`);
    if (draftCheck !== "ok") throw new Error(draftCheck);
    console.log("Chat drafts, attachments and unsent cards stayed separate through a switch and deletion in another tab.");

    await devtools.evaluate(`document.getElementById("knowledge-btn").click(); true`);
    const preferences = await waitForPageValue(devtools, `(() => {
      const panel = document.querySelector("#task-playbook");
      const sections = [...panel.querySelectorAll("details")];
      if (!panel.offsetWidth || sections.length !== 3) return null;
      return sections.map(section => {
        const summary = section.querySelector("summary");
        summary.click();
        const items = [...section.querySelectorAll("li")];
        return { label: summary.firstChild.textContent, count: Number(summary.querySelector("span").textContent),
          shown: items.filter(item => item.offsetHeight > 0 && item.textContent.trim()).length };
      });
    })()`, "the active chat's task preferences");
    if (preferences.some(({ label, count, shown }, index) =>
      label !== ["To do", "To ask", "Never do"][index] || !count || count !== shown)) {
      throw new Error("The task preference lists are missing items or did not expand.");
    }
    await devtools.evaluate(`document.getElementById("knowledge-close-btn").click(); true`);
    await checkDeviceRecovery(devtools, baseUrl);
    await devtools.evaluate(`setVoiceEngine("browser"); true`);

    await devtools.evaluate(`document.getElementById("chat-history-btn").click(); true`);
    await waitForPageValue(devtools, `(() => {
      const list = document.getElementById("chat-history-list");
      const row = list?.querySelector("[data-conversation-id]");
      return list && !list.hidden && row ? true : null;
    })()`, "the new chat in previous chats");
    await devtools.evaluate(`(() => {
      const button = document.querySelector(".chat-history-delete[aria-label^='Delete chat:']");
      if (!button) throw new Error("The delete-chat control is missing.");
      button.click();
      return true;
    })()`);
    await waitForPageValue(devtools, `Boolean(document.querySelector(".chat-delete-confirm"))`, "the chat delete confirmation");
    await devtools.evaluate(`(() => {
      const button = [...document.querySelectorAll(".chat-delete-confirm button")].find((item) => item.textContent.trim() === "Delete chat");
      if (!button) throw new Error("The confirm-delete button is missing.");
      button.click();
      return true;
    })()`);
    await waitForPageValue(devtools, `(() => {
      const row = document.querySelector("#chat-history-items [data-conversation-id]");
      const confirm = document.querySelector(".chat-delete-confirm");
      return !row && !confirm ? true : null;
    })()`, "the chat to disappear after deletion");
    const remainingChats = await devtools.evaluate(`fetch("/api/conversations", { credentials: "same-origin" }).then((response) => response.json()).then((data) => data.conversations.length)`);
    if (remainingChats !== 0) throw new Error(`The temporary chat remained after deletion (${remainingChats} chats found).`);

    await devtools.evaluate(`document.getElementById("device-control-btn").click(); true`);
    await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("device-overlay");
      return overlay && !overlay.hidden ? true : null;
    })()`, "Device Control");
    await devtools.evaluate(`(() => {
      const input = document.getElementById("device-instruction");
      input.value = "GENERATE IMAGE OF LION";
      document.getElementById("device-form").requestSubmit();
      return true;
    })()`);
    await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("media-overlay");
      const prompt = document.getElementById("media-prompt");
      const status = document.getElementById("media-job-status")?.textContent || "";
      return overlay && !overlay.hidden && prompt?.value === "GENERATE IMAGE OF LION"
        && /configure a media provider/i.test(status) ? true : null;
    })()`, "Device Control to Media Studio handoff");
    const mediaStatus = await devtools.evaluate(`document.getElementById("media-job-status").textContent`);
    if (!/configure a media provider/i.test(mediaStatus)) {
      throw new Error(`The smoke test should remain cost-free and report the unconfigured provider; received: ${mediaStatus}`);
    }
    const mediaChats = await devtools.evaluate(`fetch("/api/conversations", { credentials: "same-origin" }).then((response) => response.json()).then((data) => data.conversations)`);
    if (!mediaChats.some((conversation) => /GENERATE IMAGE OF LION/i.test(conversation.title))) {
      throw new Error("The Device Control image request was not saved to the active chat history.");
    }

    // Exercise the ready-image UI without sending a generation request to a
    // third-party service. The API dispatch path is covered by server tests.
    const voiceState = { transcriptionRequests: [], deviceInstructions: [] };
    await mockReadyMediaHandoff(devtools, voiceState);
    await devtools.evaluate(`document.getElementById("media-close-btn").click(); true`);
    // Check the input meter using the same synthetic browser microphone.
    // No recorder, upload or recognized command should result from this.
    await devtools.evaluate(`(() => {
      const media = navigator.mediaDevices;
      const original = media.getUserMedia.bind(media);
      window.testMicStreams = [];
      media.getUserMedia = async options => {
        const stream = await original(options);
        window.testMicStreams.push(stream);
        return stream;
      };
      window.restoreMic = () => { media.getUserMedia = original; };
      document.getElementById("mic-check-btn").click();
      document.getElementById("mic-check-start").click();
      return true;
    })()`);
    const micResult = await waitForPageValue(devtools, `(() => {
      const result = document.getElementById("mic-check-result");
      return result.dataset.kind && { kind: result.dataset.kind, message: result.textContent };
    })()`, "a local mic level result").catch(async error => {
      const state = await devtools.evaluate(`[document.getElementById("mic-check-result").textContent,
        document.getElementById("mic-check-dialog").open, window.testMicStreams?.length, document.visibilityState]`);
      throw new Error(error.message + JSON.stringify({ state, errors: browserErrors.exceptions }));
    });
    if (micResult.kind !== "signal") throw new Error("The synthetic microphone check failed. " + micResult.message);
    const checkedMic = await devtools.evaluate(`(() => {
      const selector = document.getElementById("mic-check-source");
      const result = document.getElementById("mic-check-result").textContent;
      const released = window.testMicStreams[0]?.getTracks().every(t => t.readyState === "ended");
      const specific = [...selector.options].find(option => option.value);
      if (!released || !result.includes("dBFS") || !specific || activeVoiceCapture || isLiveModeActive) return false;
      selector.value = specific.value;
      selector.dispatchEvent(new Event("change"));
      document.getElementById("mic-check-start").click();
      return true;
    })()`);
    if (!checkedMic) throw new Error("Mic check did not release its input or list audio devices.");
    await waitForPageValue(devtools, 'window.testMicStreams[1]?.active', "the selected input to start");
    await devtools.evaluate('document.getElementById("mic-check-close").click(); true');
    await waitForPageValue(devtools, 'window.testMicStreams[1].getTracks().every(t => t.readyState === "ended")', "mic release on close");
    const checkedInput = await devtools.evaluate(`(() => {
      const correct = window.testMicStreams[1].getAudioTracks()[0].getConstraints().deviceId?.exact === SiaVoiceActivity.selectedMicrophone();
      SiaVoiceActivity.selectMicrophone("");
      window.restoreMic();
      return correct;
    })()`);
    if (!checkedInput || voiceState.transcriptionRequests.length || voiceState.deviceInstructions.length) {
      throw new Error("The local mic check used the wrong input, uploaded audio or triggered a task.");
    }
    console.log("Local microphone check passed with synthetic input, selected device, stream release and zero transcription requests.");
    await devtools.evaluate(`document.getElementById("mic-btn").click(); true`);
    await waitForPageValue(devtools, `activeVoiceCapture?.recorder?.state === "recording"
      && document.getElementById("chat-voice-cancel").offsetHeight > 0`, "the chat mic and its Cancel control");
    const cancelled = await devtools.evaluate(`(() => {
      const tracks = activeVoiceCapture.stream.getTracks();
      document.getElementById("chat-voice-cancel").click();
      return tracks.length > 0 && tracks.every(track => track.readyState === "ended")
        && !activeVoiceCapture && document.getElementById("chat-voice-status").hidden;
    })()`);
    if (!cancelled || voiceState.transcriptionRequests.length) throw new Error("A cancelled microphone request remained active.");
    await devtools.evaluate(`document.getElementById("device-control-btn").click(); true`);
    await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("device-overlay");
      return overlay && !overlay.hidden ? true : null;
    })()`, "Device Control for the microphone handoff");
    await devtools.evaluate(`document.getElementById("device-mic-btn").click(); true`);
    await waitForPageValue(devtools, `(() => {
      const log = document.getElementById("device-log")?.innerText || "";
      return log.includes("> open calculator") && log.includes("Opened Calculator, voice smoke test.")
        ? true : null;
    })()`, "automatically captured voice task to finish");
    if (voiceState.transcriptionRequests.length !== 1
      || voiceState.transcriptionRequests[0].method !== "POST"
      || voiceState.transcriptionRequests[0].hasPostData !== true
      || !/^audio\//i.test(voiceState.transcriptionRequests[0].contentType)) {
      throw new Error(`The device microphone did not send one recorded audio request: ${JSON.stringify(voiceState.transcriptionRequests)}`);
    }
    if (voiceState.deviceInstructions.length !== 1 || voiceState.deviceInstructions[0] !== "open calculator") {
      throw new Error(`The transcribed request did not reach Device Control exactly once: ${JSON.stringify(voiceState.deviceInstructions)}`);
    }

    await devtools.evaluate(`document.getElementById("device-control-btn").click(); true`);
    await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("device-overlay");
      return overlay && !overlay.hidden ? true : null;
    })()`, "Device Control for ready-image handoff");
    await devtools.evaluate(`(() => {
      const input = document.getElementById("device-instruction");
      input.value = "SMOKE TEST RED PANDA";
      document.getElementById("device-form").requestSubmit();
      return true;
    })()`);
    await waitForPageValue(devtools, `(() => {
      const media = document.getElementById("media-overlay");
      const device = document.getElementById("device-overlay");
      const image = document.querySelector("#media-result img");
      return media && !media.hidden && device?.hidden
        && document.getElementById("media-prompt")?.value === "SMOKE TEST RED PANDA"
        && !document.getElementById("media-result")?.hidden && image ? true : null;
    })()`, "Device Control to ready Media Studio result handoff");
    await waitForPageValue(devtools, `(() => {
      const image = document.querySelector("#media-result img");
      return image?.complete && image.naturalWidth === 1 ? true : null;
    })()`, "the generated media preview to load");

    const studioCheck = await devtools.evaluate(`(async () => {
      const original = window.fetch;
      const pending = Promise.withResolvers();
      let submissions = 0;
      window.fetch = (url, options) => {
        if (url === "/api/media/generate") {
          submissions++;
          return pending.promise;
        }
        return original(url, options);
      };
      try {
        mediaGenerateBtn.click();
        await Promise.resolve();
        mediaCloseBtn.click();
        mediaStudioBtn.click();
        const locked = mediaGenerateBtn.disabled && mediaPrompt.disabled && mediaActionSelect.disabled;
        mediaGenerateBtn.click();
        pending.resolve(new Response(JSON.stringify({ error: "Simulated image rate limit" }), { status: 503 }));
        for (let i = 0; i < 50 && mediaGenerateBtn.disabled; ++i) await new Promise(resolve => setTimeout(resolve, 20));
        return { locked, submissions, notice: mediaJobStatus.textContent, enabled: !mediaGenerateBtn.disabled && !mediaPrompt.disabled };
      } finally { window.fetch = original; }
    })()`);
    if (!studioCheck.locked || !studioCheck.enabled || studioCheck.submissions !== 1 || studioCheck.notice !== "Simulated image rate limit") {
      throw new Error("Media Studio must keep one pending request and preserve the provider error. " + JSON.stringify(studioCheck));
    }
    const imageHistory = await devtools.evaluate(`(() => {
      const fixture = document.createElement("div");
      fixture.id = "media-history-fixture";
      document.body.append(fixture);
      for (const options of [
        { mediaTaskId: "../../unexpected" },
        { mediaIntent: { kind: "image", ready: false, generated: false, taskId: "590c5bd6-5c20-4b22-b5ef-67bc426abbca" } },
        { mediaIntent: { kind: "image", ready: true, generated: true, taskId: "590c5bd6-5c20-4b22-b5ef-67bc426abbca" } },
        { mediaTaskId: "590c5bd6-5c20-4b22-b5ef-67bc426abbcb" },
      ]) {
        addAssistantMessage("Image test", { category: "history" }, false, [], false, null, options);
        fixture.append(chatWindow.lastElementChild);
      }
      const details = fixture.querySelectorAll("details.generated-image");
      if (details.length !== 2 || fixture.querySelector("details img")) return false;
      for (const element of details) element.open = true;
      return true;
    })()`);
    if (!imageHistory) throw new Error("History loaded an image prematurely or accepted a malformed task id");
    await waitForPageValue(devtools, `(() => {
      const [ready, expired] = document.querySelectorAll("#media-history-fixture details");
      return ready.querySelector("img")?.naturalWidth === 1 && ready.querySelector("a[download]")
        && /expired/.test(expired.textContent) && !expired.querySelector("a") ? true : null;
    })()`, "history to display an image and explain an expired result");
    const expectedMissing = "404 " + baseUrl + "/api/media/tasks/590c5bd6-5c20-4b22-b5ef-67bc426abbcb/download";
    const missingIndex = browserErrors.badResponses.indexOf(expectedMissing);
    if (missingIndex < 0) throw new Error("The expired image did not return the expected 404");
    browserErrors.badResponses.splice(missingIndex, 1);
    console.log("Media Studio kept the failure reason and prevented double submission. History loaded a valid preview and handled an expired image.");
    await devtools.evaluate('document.getElementById("media-history-fixture").remove(); true');

    // Simulate an input unplug during a phrase, before the recorder's
    // asynchronous stop event. A partial command must never reach dispatch.
    const mutedDuringPermission = await devtools.evaluate(`(async () => {
      document.getElementById("media-close-btn").click();
      liveSpeechFallbackActive = true;
      const media = navigator.mediaDevices;
      const getUserMedia = media.getUserMedia.bind(media);
      const permission = Promise.withResolvers();
      media.getUserMedia = () => permission.promise;
      try {
        liveVoiceBtn.click();
        liveMuteBtn.click();
        const stream = await getUserMedia({ audio: true });
        permission.resolve(stream);
        await permission.promise;
        return liveState === "MUTED" && liveMicStream === stream &&
          !stream.getAudioTracks()[0].enabled && !liveSegmentRecorder &&
          liveMicStatus.textContent.includes("muted");
      } finally {
        media.getUserMedia = getUserMedia;
      }
    })()`);
    if (!mutedDuringPermission) throw new Error("A late permission response reactivated a muted microphone.");
    await devtools.evaluate(`liveMuteBtn.click(); true`);
    await waitForPageValue(devtools, `liveSegmentRecorder && liveSegmentHadVoice`, "an active Live Voice phrase");
    const interrupted = await devtools.evaluate(`(() => {
      const track = liveMicStream.getAudioTracks()[0];
      track.stop();
      track.dispatchEvent(new Event("ended"));
      return { state: liveState, released: !liveMicStream, label: liveMuteLabel.textContent };
    })()`);
    if (interrupted.state !== "ERROR" || !interrupted.released || interrupted.label !== "Retry mic") {
      throw new Error("Live Voice did not stop after losing its input: " + JSON.stringify(interrupted));
    }
    await waitForPageValue(devtools, `!liveSegmentRecorder && !liveSegmentTranscribing`, "release of the interrupted recorder");
    if (voiceState.transcriptionRequests.length !== 1) throw new Error("Interrupted audio was uploaded.");

    // Exercise actual MediaRecorder, pause detection, chat dispatch and
    // persisted reply. Only the transcript and loudspeaker are simulated.
    voiceState.transcript = "Open my calendar";
    await devtools.evaluate(`(() => {
      window.smokeReplies = [];
      const request = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (url === "/api/voice/transcribe") {
          window.fetch = request;
          // Inspect only the fake mic's two tone bursts, never real audio.
          window.smokeAudio = options.body.arrayBuffer().then(bytes => getAudioContext().decodeAudioData(bytes)).then(decoded => {
            const samples = decoded.getChannelData(0);
            const frame = Math.round(decoded.sampleRate / 100);
            const durations = [];
            let first = -1, last = -1;
            for (let i = 0; i + frame <= samples.length; i += frame) {
              let energy = 0;
              for (let j = i; j < i + frame; j++) energy += samples[j] * samples[j];
              if (Math.sqrt(energy / frame) < 0.015) continue;
              if (first === -1) first = i;
              if (last === -1 || i - last > frame * 10) durations.push(0);
              durations[durations.length - 1] += 10;
              last = i;
            }
            return { onset: Math.round(1000 * first / decoded.sampleRate), durations };
          }).catch(error => ({ error: error.name }));
        }
        return request(url, options);
      };
      speakText = (text, button, done) => {
        window.smokeReplies.push(text);
        window.setTimeout(done, 100);
      };
      liveMuteBtn.click();
      return true;
    })()`);
    await waitForPageValue(devtools, `(() => {
      if (!liveSegmentRecorder || !liveSegmentHadVoice || Date.now() - liveSegmentLastVoiceAt < 120) return null;
      // Simulate the browser finalizing only the first part of a request.
      liveSegmentNativeFinal = true;
      lastSpokenText = "Open";
      handleLiveSpeechResult("Open", true);
      return true;
    })()`, "the first pause inside the live request");
    const spoken = await waitForPageValue(devtools, `(() => {
      if (!window.smokeReplies.length || liveState !== "LISTENING") return null;
      document.getElementById("live-end-btn").click();
      return window.smokeReplies;
    })()`, "Live Voice to reply and resume listening").catch(async error => {
      const state = await devtools.evaluate(`({
        state: liveState, recordedSpeech: liveSegmentHadVoice,
        recorder: liveSegmentRecorder?.state, replies: window.smokeReplies.length,
        pendingTask: Boolean(chatWorkWatch), muted: isLiveMuted
      })`);
      throw new Error(error.message + " " + JSON.stringify({ ...state, recordings: voiceState.transcriptionRequests.length }));
    });
    if (voiceState.transcriptionRequests.length !== 2 || spoken.length !== 1 || !/Which calendar should I open/i.test(spoken[0])) {
      throw new Error("Live Voice did not route the full request exactly once and ask which calendar to open.");
    }
    const audio = await devtools.evaluate("window.smokeAudio");
    if (!audio?.durations || audio.durations.length !== 2 || audio.onset < 80 || audio.durations[0] < 850 || audio.durations[1] < 650) {
      throw new Error("Live Voice clipped the start or end of the synthetic recording: " + JSON.stringify(audio));
    }
    console.log("Synthetic microphone timing in milliseconds", audio);
    const liveHistory = await devtools.evaluate(`fetch("/api/history?conversationId=" + encodeURIComponent(activeConversationId))
      .then(response => response.json()).then(data => data.messages.slice(-2))`);
    if (liveHistory[0]?.content !== voiceState.transcript || liveHistory[1]?.content !== spoken[0]) {
      throw new Error("The complete Live Voice request and answer were not saved together.");
    }

    // Keep the first reply pending while the user touches voice controls.
    // Return a known server error, then lose the next answer after it is saved.
    const controls = await devtools.evaluate(`(async () => {
      const original = window.fetch;
      const first = Promise.withResolvers();
      const probe = window.liveReplyTest = { original, posts: 0, speech: smokeReplies.length };
      window.fetch = async (url, options) => {
        if (url !== "/api/chat") return original(url, options);
        if (++probe.posts === 1) return first.promise;
        if (probe.posts !== 2) throw new Error("Unexpected live submission");
        const response = await original(url, options);
        probe.saved = await response.json();
        return Response.json({});
      };
      liveVoiceBtn.click();
      const reply = dispatchLiveConversation("Tell me a short story");
      liveOrb.click();
      const orbState = liveState;
      liveMuteBtn.click();
      const muted = liveState === "MUTED";
      liveMuteBtn.click();
      const resumedState = liveState;
      first.resolve(Response.json({ code: "AI_PROVIDER_RATE_LIMITED", error: "Temporary provider limit" }, {status: 503}));
      await reply;
      return { orbState, muted, resumedState, posts: probe.posts, active: isLiveModeActive };
    })()`);
    if (controls.orbState !== "THINKING" || !controls.muted || controls.resumedState !== "THINKING" ||
        controls.posts !== 1 || !controls.active) {
      throw new Error("Voice controls interrupted a pending task or hid the provider error " + JSON.stringify(controls));
    }
    await waitForPageValue(devtools, `liveState === "LISTENING" && liveAssistantCaption.textContent === "Temporary provider limit"
      && !chatWorkWatch && liveMicStream?.getAudioTracks()[0]?.enabled`, "Live Voice recovery after a provider error");
    await devtools.evaluate(`dispatchLiveConversation("What is 753 minus 298?").then(() => true)`);
    await waitForPageValue(devtools, `!isLiveModeActive && !chatWorkWatch && !historyLoading && !sendBtn.disabled`,
      "the saved reply after incomplete Live Voice data");
    const verified = await devtools.evaluate(`(() => {
      const { original, posts, speech, saved } = liveReplyTest;
      window.fetch = original;
      delete window.liveReplyTest;
      const rows = [...chatWindow.querySelectorAll(".msg")];
      return posts === 2 && speech === smokeReplies.length && saved?.answer === "455" &&
        rows.filter(row => row.dataset.messageId === saved.userMessageId).length === 1 &&
        rows.filter(row => row.dataset.messageId === saved.assistantMessageId).length === 1 &&
        rows.at(-1).dataset.messageId === saved.assistantMessageId &&
        rows.at(-1).querySelector(".bubble")?.innerText.trim() === saved.answer &&
        !chatWindow.querySelector("[data-lost-reply]");
    })()`);
    if (!verified) throw new Error("Incomplete Live Voice reply was lost, spoken or duplicated");
    console.log("Live Voice waited through orb and mute interactions, resumed after a provider error and recovered one saved answer.");

    await delay(250);
    const issues = Object.entries(browserErrors).filter(([, values]) => values.length);
    if (issues.length) throw new Error(`Browser errors detected: ${JSON.stringify(Object.fromEntries(issues))}`);

    await devtools.evaluate('document.getElementById("owner-signout").click(); true');
    await waitForPageValue(devtools, 'document.body?.dataset.view === "login" && !document.getElementById("message-input")',
      "the signed-out page");
    console.log("Browser checks passed for sign-in, chat history, device recovery, media, synthetic voice and owner sign-out.");
  } finally {
    await closeBrowser(devtools);
    await stopProcess(chrome);
    await stopProcess(server);
    await removeScratchDirectory(scratchRoot);
  }
}

main().catch((error) => {
  console.error(`Browser smoke failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
