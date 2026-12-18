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
    this.socket.close();
  }
}

async function waitForPageValue(devtools, expression, description) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await devtools.evaluate(expression);
    if (value) return value;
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

async function stopChromeProfileProcesses(profileDir) {
  if (process.platform !== "win32") return;

  const safeProfileDir = profileDir.replace(/'/g, "''");
  const script = [
    `$profile = '${safeProfileDir}'`,
    "$deadline = (Get-Date).AddSeconds(15)",
    "do {",
    "  $remainingProcesses = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -in @('chrome.exe', 'chromium.exe') -and $_.CommandLine -and $_.CommandLine.Contains($profile) -and $_.CommandLine -match '--user-data-dir=' })",
    "  if ($remainingProcesses.Count -eq 0) { exit 0 }",
    "  foreach ($item in $remainingProcesses) { try { Stop-Process -Id $item.ProcessId -Force -ErrorAction Stop } catch {} }",
    "  Start-Sleep -Milliseconds 250",
    "} while ((Get-Date) -lt $deadline)",
    "exit 1",
  ].join("\n");

  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
}

async function removeScratchDirectory(directory) {
  const transientWindowsLockCodes = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fs.rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!transientWindowsLockCodes.has(error?.code) || attempt === 7) throw error;
      await delay(250 * (attempt + 1));
    }
  }
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error("Chrome was not found. Set CHROME_PATH to the browser executable.");

  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sia-browser-smoke-"));
  const dataDir = path.join(scratchRoot, "data");
  const profileDir = path.join(scratchRoot, "chrome-profile");
  await fs.mkdir(dataDir, { recursive: true });
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const server = spawn(process.execPath, [path.join(projectRoot, "server", "index.js")], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      SIA_PASSWORD: "browser-smoke-only-password",
      SESSION_SECRET: "browser-smoke-only-session-secret",
      OPENROUTER_API_KEY: "",
      SIA_MEDIA_PROVIDER: "runway",
      RUNWAYML_API_SECRET: "",
      NEON_DATABASE_URL: "",
      DATABASE_URL: "",
      ANDROID_PAIR_TOKEN: "browser-smoke-only-pair-token",
      SIA_DATA_DIR: dataDir,
      RAILWAY_VOLUME_MOUNT_PATH: dataDir,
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

    chrome = spawn(chromePath, [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ], { stdio: "ignore", detached: process.platform !== "win32" });

    const activePortFile = path.join(profileDir, "DevToolsActivePort");
    let devtoolsPort;
    const chromeDeadline = Date.now() + timeoutMs;
    while (Date.now() < chromeDeadline && !devtoolsPort) {
      if (chrome.exitCode !== null) throw new Error(`Chrome exited before starting (code ${chrome.exitCode}).`);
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
    const requestTypes = new Map();
    devtools.on("Network.requestWillBeSent", ({ requestId, type }) => requestTypes.set(requestId, type));
    devtools.on("Network.loadingFailed", ({ requestId, errorText }) => {
      if (requestTypes.get(requestId) !== "WebSocket") browserErrors.failedRequests.push(errorText);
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
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SIA page did not finish loading.")), timeoutMs);
      devtools.on("Page.loadEventFired", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await devtools.send("Page.navigate", { url: baseUrl });
    await loaded;

    const initialState = await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("login-overlay");
      const title = document.title;
      const auth = document.querySelector("#login-box h2, .login-box h2")?.textContent || "";
      return document.readyState === "complete" && overlay && !overlay.hidden && title.includes("SIA")
        ? { title, auth, composer: Boolean(document.getElementById("message-input")) }
        : null;
    })()`, "SIA's password screen");
    if (initialState.auth !== "Sia is locked" || !initialState.composer) {
      throw new Error(`Unexpected unauthenticated SIA page state: ${JSON.stringify(initialState)}`);
    }

    await devtools.evaluate(`(() => {
      const field = document.getElementById("login-password");
      field.value = "browser-smoke-only-password";
      document.getElementById("login-form").requestSubmit();
      return true;
    })()`);
    await waitForPageValue(devtools, `(() => {
      const overlay = document.getElementById("login-overlay");
      return overlay && overlay.hidden ? true : null;
    })()`, "the authenticated chat screen");

    await devtools.evaluate(`document.getElementById("new-chat-btn").click(); true`);
    const created = await waitForPageValue(devtools, `(() => {
      const row = document.querySelector("#chat-history-items .chat-history-row [data-conversation-id]");
      return row ? { id: row.dataset.conversationId, title: row.textContent } : null;
    })()`, "a newly created chat");
    if (!created.id) throw new Error("SIA did not create a chat from the new-chat button.");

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

    await delay(250);
    const issues = Object.entries(browserErrors).filter(([, values]) => values.length);
    if (issues.length) throw new Error(`Browser errors detected: ${JSON.stringify(Object.fromEntries(issues))}`);

    console.log(`Browser smoke passed: ${initialState.title}; password screen, sign-in, new chat, previous chats, chat deletion, Device Control to Media Studio routing, and media chat-history persistence verified.`);
  } finally {
    devtools?.close();
    await stopProcess(chrome);
    try {
      await stopChromeProfileProcesses(profileDir);
    } finally {
      await stopProcess(server);
    }
    await removeScratchDirectory(scratchRoot);
  }
}

main().catch((error) => {
  console.error(`Browser smoke failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
