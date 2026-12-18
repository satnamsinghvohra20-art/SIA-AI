const { spawn, execFile } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MAX_RESPONSE_BYTES = 1024 * 1024;
const STARTUP_TIMEOUT_MS = 60_000;

const HOST_SCRIPT = `[Console]::Out.WriteLine('SIA_READY'); while ($line = [Console]::In.ReadLine()) { try { Invoke-Expression $line } catch { [Console]::Error.WriteLine($_.Exception.Message) } }`;

function parsePowerShellInvocation(args) {
  const list = Array.isArray(args) ? args : [];
  const commandIndex = list.findIndex((arg) => String(arg).toLowerCase() === "-command");
  if (commandIndex < 0 || commandIndex + 1 >= list.length) return null;
  const script = String(list[commandIndex + 1] || "");
  // These scripts depend on a fresh process or direct console output. Keep
  // them on execFile instead of changing their behavior in the shared session.
  if (list.some((arg) => ["-sta", "-executionpolicy", "-file"].includes(String(arg).toLowerCase()))) return null;
  if (/\bexit\b|\[\s*Console\s*\]::Out\.Write/i.test(script)) return null;
  return script;
}

function isolateAddTypeNames(script, id) {
  const prefix = `SiaCommand_${String(id).replace(/[^a-zA-Z0-9_]/g, "")}_`;
  const names = new Map();
  const rewritten = String(script).replace(/\b(class|enum|interface|struct)\s+([A-Za-z_]\w*)/g, (_match, declaration, name) => {
    const isolated = names.get(name) || `${prefix}${name}`;
    names.set(name, isolated);
    return `${declaration} ${isolated}`;
  });
  let output = rewritten;
  for (const [name, isolated] of names) {
    output = output.replace(new RegExp(`\\b${name}\\b`, "g"), isolated);
  }
  return output;
}

function createPowerShellRunner({
  platform = os.platform(),
  spawnImpl = spawn,
  execFileImpl = execFile,
} = {}) {
  let session = null;
  let queue = Promise.resolve();

  function oneOff(command, args, options = {}) {
    return new Promise((resolve, reject) => {
      execFileImpl(command, args, { timeout: 3000, windowsHide: true, ...options }, (error, stdout, stderr) => {
        if (error) return reject(new Error(stderr?.toString() || error.message));
        resolve(stdout?.toString().trim() || "");
      });
    });
  }

  function failSession(state, error) {
    if (!state || state.failed) return;
    state.failed = true;
    if (state.readyTimer) clearTimeout(state.readyTimer);
    if (session === state) session = null;
    const failure = error instanceof Error ? error : new Error(String(error || "The Windows shell stopped."));
    if (!state.ready) state.rejectReady(failure);
    if (state.pending) {
      const pending = state.pending;
      state.pending = null;
      clearTimeout(pending.timer);
      pending.reject(failure);
    }
    if (state.child && !state.child.killed) state.child.kill();
  }

  function startSession() {
    const state = { child: null, ready: false, failed: false, pending: null, buffer: "", stderrBuffer: "", readyTimer: null };
    state.readyPromise = new Promise((resolve, reject) => {
      state.resolveReady = resolve;
      state.rejectReady = reject;
    });
    session = state;
    try {
      state.child = spawnImpl("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", HOST_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      failSession(state, error);
      return state.readyPromise;
    }

    state.child.stdout.setEncoding("utf8");
    state.child.stderr.setEncoding("utf8");
    state.child.stdout.on("data", (chunk) => {
      state.buffer += chunk;
      if (Buffer.byteLength(state.buffer, "utf8") > MAX_RESPONSE_BYTES) {
        failSession(state, new Error("The Windows command returned too much output."));
        return;
      }
      let lineEnd = state.buffer.indexOf("\n");
      while (lineEnd >= 0) {
        const line = state.buffer.slice(0, lineEnd).replace(/\r$/, "");
        state.buffer = state.buffer.slice(lineEnd + 1);
        if (!line) {
          lineEnd = state.buffer.indexOf("\n");
          continue;
        }
        if (line === "SIA_READY" && !state.ready) {
          state.ready = true;
          if (state.readyTimer) clearTimeout(state.readyTimer);
          state.resolveReady(state);
        } else if (line.startsWith("SIA_RESPONSE|")) {
          const fields = line.split("|", 4);
          if (!state.pending || fields[1] !== state.pending.id || fields.length !== 4) {
            failSession(state, new Error("The Windows shell returned an unexpected response."));
            return;
          }
          const pending = state.pending;
          state.pending = null;
          clearTimeout(pending.timer);
          let responseText = "";
          try { responseText = Buffer.from(fields[3], "base64").toString("utf8"); }
          catch { pending.reject(new Error("The Windows shell returned unreadable command output.")); }
          if (fields[2] === "OK") pending.resolve(responseText.trim());
          else pending.reject(new Error(responseText || "The Windows command failed."));
        } else {
          failSession(state, new Error("The Windows shell returned an unexpected response."));
          return;
        }
        lineEnd = state.buffer.indexOf("\n");
      }
    });
    state.child.stderr.on("data", (chunk) => {
      state.stderrBuffer = `${state.stderrBuffer}${chunk}`.slice(-2000);
    });
    state.child.once("error", (error) => failSession(state, error));
    state.child.once("exit", (code, signal) => {
      if (!state.failed) failSession(state, new Error(`The Windows shell stopped (exit ${code ?? signal ?? "unknown"}).`));
    });
    state.child.stdin.on("error", (error) => failSession(state, error));
    state.readyTimer = setTimeout(() => {
      const details = state.stderrBuffer.trim();
      failSession(state, new Error(`The Windows shell did not start in time.${details ? ` ${details}` : ""}`));
    }, STARTUP_TIMEOUT_MS);
    return state.readyPromise;
  }

  function ensureSession() {
    if (session && !session.failed) return session.ready ? Promise.resolve(session) : session.readyPromise;
    return startSession();
  }

  async function execute(script, timeout) {
    let state;
    try {
      state = await ensureSession();
    } catch (error) {
      // Keep actions working if the persistent shell cannot be created.
      return { fallback: true, error };
    }
    const id = randomUUID();
    const isolatedScript = isolateAddTypeNames(script, id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        failSession(state, new Error(`The Windows action timed out after ${timeout} ms.`));
      }, timeout);
      state.pending = { id, timer, resolve, reject };
      const scriptBase64 = Buffer.from(isolatedScript, "utf8").toString("base64");
      const command = `$siaRequestId = '${id}'; try { $scriptText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${scriptBase64}')); $scriptBlock = [ScriptBlock]::Create('$ErrorActionPreference = ''Stop'';' + [char]10 + $scriptText); $result = & $scriptBlock; $outputText = if ($null -eq $result) { '' } else { [string]($result | Out-String -Width 8192) }; $payload = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($outputText.TrimEnd([char]13, [char]10))); [Console]::Out.WriteLine('SIA_RESPONSE|' + $siaRequestId + '|OK|' + $payload) } catch { $payload = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$_.Exception.Message)); [Console]::Out.WriteLine('SIA_RESPONSE|' + $siaRequestId + '|ERR|' + $payload) }`;
      const request = command;
      state.child.stdin.write(`${request}\n`, (error) => {
        if (error) failSession(state, error);
      });
    });
  }

  function enqueue(operation) {
    const result = queue.then(operation, operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  function run(command, args = [], options = {}) {
    const isPowerShell = platform === "win32" && path.basename(String(command)).toLowerCase() === "powershell.exe";
    const script = isPowerShell ? parsePowerShellInvocation(args) : null;
    if (!script) return oneOff(command, args, options);
    const timeout = Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : 3000;
    return enqueue(async () => {
      const result = await execute(script, timeout);
      if (result?.fallback) return oneOff(command, args, options);
      return result;
    });
  }

  function warm() {
    if (platform !== "win32") return Promise.resolve(false);
    return enqueue(async () => {
      await ensureSession();
      return true;
    });
  }

  function close() {
    if (session) failSession(session, new Error("The Windows shell is closing."));
  }

  return { run, warm, close };
}

const defaultRunner = createPowerShellRunner();
process.once("exit", defaultRunner.close);

module.exports = { ...defaultRunner, createPowerShellRunner };
