const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const desktopBridge = require("../server/deviceControl/desktopBridge");
const { HOSTED_ENVIRONMENT_MARKERS } = require("../server/deviceControl/runtimeEnvironment");

const system = require("../server/deviceControl/handlers/system");

test("system app launch routes to the paired PC when only Railway revision metadata is present", async (t) => {
  const originalEnv = Object.fromEntries(HOSTED_ENVIRONMENT_MARKERS.map((name) => [name, process.env[name]]));
  const previousConnected = desktopBridge.isConnected;
  const previousSendCommand = desktopBridge.sendCommand;
  for (const name of HOSTED_ENVIRONMENT_MARKERS) delete process.env[name];
  process.env.RAILWAY_GIT_COMMIT_SHA = "hosted-revision-only";
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "revision-session" && ownerId === "revision-owner";
  desktopBridge.sendCommand = async (...args) => {
    assert.equal(args[0], "revision-session");
    assert.equal(args[1], "open_app");
    assert.deepEqual(args[2], { app: "calculator", query: undefined });
    assert.equal(args[3], "revision-owner");
    return { opened: "Calculator", verifiedWindow: true };
  };
  t.after(() => {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    desktopBridge.isConnected = previousConnected;
    desktopBridge.sendCommand = previousSendCommand;
  });

  const result = await system.openApp({ app: "calculator" }, { sessionId: "revision-session", ownerId: "revision-owner" });
  assert.deepEqual(result, { opened: "Calculator", verifiedWindow: true });
  assert.equal(system.resolveApp("Free Fire MAX"), "free fire");
  assert.equal(system.resolveApp("Obsidian"), null);
  assert.equal(system.resolveApp("Obsidian", { isDesktopCompanion: true }), "obsidian");
  assert.equal(system.resolveApp("notepad.exe"), null);
  assert.equal(system.resolveApp("Free Fire and send a message"), null);
});

test("Windows native app launches require a visible matching window before success", async () => {
  const envNames = HOSTED_ENVIRONMENT_MARKERS;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    let script;
    const result = await system.openApp({ app: "notepad" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      windowsAppWindowTimeoutMs: 0,
      runImpl: async (_command, args) => {
        script = args.at(-1);
        return JSON.stringify({
          code: "WINDOW_VISIBLE",
          opened: "notepad",
          processId: 42,
          windowTitle: "Untitled - Notepad",
          verifiedWindow: true,
        });
      },
    });
    assert.deepEqual(result, {
      opened: "notepad",
      mode: "desktop_app",
      processId: 42,
      windowTitle: "Untitled - Notepad",
      verifiedWindow: true,
    });
    assert.match(script, /Start-Process -FilePath 'notepad' -PassThru/);
    assert.match(script, /MainWindowHandle -ne \[IntPtr\]::Zero/);
    assert.match(script, /MainWindowTitle/);
    assert.match(script, /'notepad'/);

    await assert.rejects(system.openApp({ app: "notepad" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      windowsAppWindowTimeoutMs: 0,
      runImpl: async () => JSON.stringify({ code: "LAUNCH_UNVERIFIED", processId: 43, verifiedWindow: false }),
    }), /could not verify its visible window/i);
  } finally {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("Linux screenshot reports a clear error when ImageMagick is missing", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sia-linux-screenshot-"));
  try {
    const missingCommand = Object.assign(new Error("spawn import ENOENT"), { code: "ENOENT" });
    await assert.rejects(system.takeScreenshot({}, {
      platform: "linux",
      screenshotDir: tempDir,
      runImpl: async () => { throw missingCommand; },
    }), /Linux screen capture needs ImageMagick's 'import' command and an active graphical display/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Windows screenshot allows a cold PowerShell startup and validates the saved image", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sia-windows-screenshot-"));
  try {
    const result = await system.takeScreenshot({}, {
      platform: "win32",
      screenshotDir: tempDir,
      runImpl: async (command, args, options) => {
        assert.equal(command, "powershell.exe");
        assert.equal(options.timeout, 60_000);
        const script = args.at(-1);
        assert.match(script, /CopyFromScreen/);
        const savePath = script.match(/\$bmp\.Save\('([^']+)'/i)?.[1];
        assert.ok(savePath);
        fs.writeFileSync(savePath.replace(/\//g, path.sep), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      },
    });
    assert.equal(fs.statSync(result.screenshot).size, 8);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("system information labels Windows clearly and reports architecture separately", async () => {
  const info = await system.getSystemInfo();
  const platformNames = { win32: "Windows", darwin: "macOS", linux: "Linux" };

  assert.equal(info.platform, platformNames[process.platform] || process.platform);
  assert.equal(info.architecture, os.arch());
  assert.equal(info.uptimeFormatted, system.formatUptime(info.uptimeSeconds));
  assert.ok(Number.isInteger(info.cpuCount) && info.cpuCount > 0);
});

test("system uptime formatting preserves days, hours, minutes, and seconds", () => {
  assert.equal(system.formatUptime(18_979), "5h 16m 19s");
  assert.equal(system.formatUptime(90_061), "1d 1h 1m 1s");
  assert.equal(system.formatUptime(0), "0s");
});

test("Windows Calculator uses its installed app ID and verifies only its window quickly", async () => {
  const envNames = ["RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_ID", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    let launchCall;
    const verificationCalls = [];
    let windowChecks = 0;
    const result = await system.openApp({ app: "calculater" }, {
      platform: "win32",
      focusImpl: async () => false,
      launchImpl: async (...args) => { launchCall = args; return true; },
      runImpl: async (command, args, options) => {
        verificationCalls.push({ command, args, options });
        windowChecks += 1;
        return windowChecks === 1
          ? "SIA_CALCULATOR_WINDOW_NOT_FOUND"
          : '{"processId":42,"title":"Calculator","visible":true,"activated":false}';
      },
    });

    assert.deepEqual(launchCall, ["explorer.exe", ["shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"]]);
    assert.equal(verificationCalls.length, 2);
    assert.ok(verificationCalls.every((call) => call.command === "powershell.exe"));
    assert.match(verificationCalls[0].args.at(-1), /SetForegroundWindow/);
    assert.match(verificationCalls[1].args.at(-1), /ApplicationFrameHost/);
    assert.equal(verificationCalls[0].options.timeout, 10_000);
    assert.equal(verificationCalls[1].options.timeout, 5_000);
    assert.deepEqual(result, { opened: "Calculator", mode: "packaged_app", verifiedWindow: true, windowTitle: "Calculator" });

    await assert.rejects(system.openApp({ app: "calculator" }, {
      platform: "win32",
      focusImpl: async () => false,
      calculatorWindowTimeoutMs: 0,
      launchImpl: async () => true,
      runImpl: async () => "SIA_CALCULATOR_WINDOW_NOT_FOUND",
    }), /could not verify a visible Calculator window/i);
  } finally {
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("Windows Calculator waits for its packaged app window to become visible", async () => {
  const envNames = ["RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_ID", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    const verificationCalls = [];
    const noWindow = "SIA_CALCULATOR_WINDOW_NOT_FOUND";
    const calculatorWindow = '{"processId":42,"title":"Calculator","visible":true,"activated":false}';
    const result = await system.openApp({ app: "calculator" }, {
      platform: "win32",
      focusImpl: async () => false,
      launchImpl: async () => true,
      calculatorWindowTimeoutMs: 1_000,
      waitImpl: async () => {},
      runImpl: async (_command, args, options) => {
        verificationCalls.push({ args, options });
        const pollIndex = verificationCalls.length - 1;
        return pollIndex > 1 ? calculatorWindow : noWindow;
      },
    });

    assert.equal(verificationCalls.length, 3, "the second window poll should find the delayed Calculator window");
    assert.equal(verificationCalls[0].options.timeout, 10_000);
    assert.ok(verificationCalls.slice(1).every((call) => call.options.timeout === 5_000));
    assert.deepEqual(result, { opened: "Calculator", mode: "packaged_app", verifiedWindow: true, windowTitle: "Calculator" });
  } finally {
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("Windows Calculator restores and focuses its visible packaged window when generic activation fails", async () => {
  const envNames = ["RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_ID", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    let launchCalled = false;
    let runCall;
    const result = await system.openApp({ app: "calculator" }, {
      platform: "win32",
      focusImpl: async () => false,
      launchImpl: async () => { launchCalled = true; return true; },
      runImpl: async (command, args, options) => {
        runCall = { command, args, options };
        return '{"processId":42,"title":"Calculator","visible":true,"activated":true}';
      },
    });

    assert.equal(runCall.command, "powershell.exe");
    assert.match(runCall.args.at(-1), /ShowWindowAsync/);
    assert.match(runCall.args.at(-1), /SetForegroundWindow/);
    assert.equal(launchCalled, false);
    assert.deepEqual(result, {
      opened: "Calculator",
      mode: "existing_window_focused",
      alreadyOpen: true,
      verifiedWindow: true,
      windowTitle: "Calculator",
    });
  } finally {
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("Windows Free Fire launch uses its installed Start app and requires a visible game window", async () => {
  const envNames = HOSTED_ENVIRONMENT_MARKERS;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  process.env.RAILWAY_GIT_COMMIT_SHA = "test-hosted-marker";
  try {
    let script;
    let options;
    const result = await system.openApp({ app: "Free Fire MAX" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      runImpl: async (_command, args, runOptions) => {
        script = args.at(-1);
        options = runOptions;
        return JSON.stringify({
          code: "WINDOW_VISIBLE",
          opened: "Free Fire MAX x NARUTO",
          windowTitle: "Free Fire MAX x NARUTO",
          verifiedWindow: true,
        });
      },
    });
    assert.deepEqual(result, {
      opened: "Free Fire MAX x NARUTO",
      mode: "windows_start_app",
      verifiedWindow: true,
      windowTitle: "Free Fire MAX x NARUTO",
    });
    assert.equal(options.timeout, 45_000);
    assert.match(script, /Get-StartApps/);
    assert.match(script, /Free\\s\+Fire/);
    assert.match(script, /Start-Process -FilePath \$appId/);
    assert.match(script, /MainWindowTitle -match 'Free\\s\+Fire'/);

    await assert.rejects(system.openApp({ app: "free fire" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      runImpl: async () => JSON.stringify({ code: "APP_NOT_FOUND" }),
    }), /not registered in this PC's Windows Start apps/i);
    await assert.rejects(system.openApp({ app: "free fire" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      runImpl: async () => JSON.stringify({ code: "LAUNCH_UNVERIFIED", verifiedWindow: false }),
    }), /could not verify a visible Free Fire window/i);
  } finally {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("Windows local companion opens any safe exact Start app and verifies its visible window", async () => {
  const envNames = HOSTED_ENVIRONMENT_MARKERS;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  process.env.RAILWAY_GIT_COMMIT_SHA = "test-hosted-marker";
  try {
    let script;
    const result = await system.openApp({ app: "Obsidian" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      runImpl: async (_command, args) => {
        script = args.at(-1);
        return JSON.stringify({
          code: "WINDOW_VISIBLE",
          opened: "Obsidian",
          windowTitle: "Obsidian",
          verifiedWindow: true,
        });
      },
    });
    assert.deepEqual(result, {
      opened: "Obsidian",
      mode: "windows_start_app",
      verifiedWindow: true,
      windowTitle: "Obsidian",
    });
    assert.match(script, /Get-StartApps/);
    assert.match(script, /\^obsidian\$/i);
    assert.match(script, /MainWindowTitle -match \$titlePattern/);

    await assert.rejects(system.openApp({ app: "Not installed app" }, {
      platform: "win32",
      isDesktopCompanion: true,
      focusImpl: async () => false,
      runImpl: async () => JSON.stringify({ code: "APP_NOT_FOUND" }),
    }), /couldn't find an installed Windows app named/i);
  } finally {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("WhatsApp checks for an existing Windows tab and opens one web page only on a confirmed miss", async () => {
  for (const status of ["FOCUSED", "UNCONFIRMED", "NOT_FOUND"]) {
    const scripts = [];
    const result = system.openApp({ app: "whatsapp" }, {
      platform: "win32",
      runImpl: async (_cmd, args) => {
        scripts.push(args.at(-1));
        return scripts.length === 1 ? status : "URL_LAUNCH_REQUESTED";
      },
    });
    if (status === "UNCONFIRMED") await assert.rejects(result, /didn't open another tab/);
    else assert.equal((await result).reused, status === "FOCUSED");
    assert.match(scripts[0], /GetForegroundWindow/);
    assert.match(scripts[0], /SelectionItemPattern/);
    assert.equal(scripts.length, status === "NOT_FOUND" ? 2 : 1);
    if (scripts.length === 2) assert.match(scripts[1], /https:\/\/web\.whatsapp\.com\//);
  }
});

test("Windows window activation retries for a bounded period", async () => {
  let captured;
  const focused = await system.focusExistingWindow("calculator", {
    platform: "win32",
    timeoutMs: 1_500,
    runImpl: async (command, args, options) => {
      captured = { command, args, options };
      return "FOCUSED";
    },
  });

  assert.equal(focused, true);
  assert.equal(captured.command, "powershell.exe");
  assert.match(captured.args.at(-1), /Start-Sleep -Milliseconds 250/);
  assert.match(captured.args.at(-1), /while \(\[DateTime\]::UtcNow -lt \$deadline\)/);
  assert.equal(captured.options.timeout, 6_500);
});

test("URL normalization permits only valid http(s) web addresses", () => {
  assert.equal(system.normalizeUrl("example.com/path"), "https://example.com/path");
  assert.equal(system.normalizeUrl("http://localhost:3000/health"), "http://localhost:3000/health");
  for (const url of ["javascript:alert(1)", "file:///C:/Windows", "ftp://example.com", "https://user:pass@example.com", "https://example.com/has space"]) {
    assert.throws(() => system.normalizeUrl(url), /Only http|credentials|whitespace/);
  }
});

test("Windows URL launch waits for a quoted PowerShell success and reports failures", async () => {
  const envNames = ["RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_ID", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    const target = "https://example.com/path?q=O'Reilly&x=$env:PATH&y=`$(calc)";
    let captured;
    const result = await system.openUrl({ url: target }, {
      platform: "win32",
      runImpl: async (command, args, options) => {
        captured = { command, args, options };
        return "URL_LAUNCH_REQUESTED";
      },
    });
    assert.equal(result.openedUrl, new URL(target).href);
    assert.equal(captured.command, "powershell.exe");
    assert.equal(captured.options.timeout, 15_000);
    const script = captured.args.at(-1);
    assert.match(script, /Start-Process -FilePath 'https:\/\/example\.com\/path/);
    assert.match(script, /O%27Reilly/);
    assert.match(script, /\$env:PATH/);
    assert.match(script, /`\$\(calc\)/);

    await assert.rejects(system.openUrl({ url: target }, {
      platform: "win32",
      runImpl: async () => { throw new Error("PowerShell launch failed"); },
    }), /PowerShell launch failed/);
    await assert.rejects(system.openUrl({ url: target }, {
      platform: "win32",
      runImpl: async () => "",
    }), /did not confirm/);
  } finally {
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("browser launch failure is not reported as an opened URL", async () => {
  const envNames = ["RAILWAY_PUBLIC_DOMAIN", "RAILWAY_SERVICE_ID"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  envNames.forEach((name) => delete process.env[name]);
  try {
    await assert.rejects(system.openUrl({ url: "https://example.com" }, {
      platform: "linux",
      launchImpl: async () => false,
    }), /Linux browser launcher could not start/);
  } finally {
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("running-app query allows slow Windows PowerShell startup and parses one result", async () => {
  let options;
  const result = await system.listRunningApps({}, {
    platform: "win32",
    runImpl: async (_command, _args, receivedOptions) => {
      options = receivedOptions;
      return JSON.stringify({ Id: 42, ProcessName: "CalculatorApp", MainWindowTitle: "Calculator" });
    },
  });

  assert.equal(options.timeout, 45_000);
  assert.equal(result.success, true);
  assert.equal(result.count, 1);
  assert.equal(result.scope, "desktop_windows");
  assert.ok(Number.isFinite(Date.parse(result.observedAt)));
  assert.deepEqual(result.windows, [{ pid: 42, name: "CalculatorApp", title: "Calculator", minimized: false }]);
});

test("running-app query surfaces a timeout instead of reporting zero windows", async () => {
  await assert.rejects(
    system.listRunningApps({}, { platform: "win32", runImpl: async () => { throw new Error("ETIMEDOUT"); } }),
    /Windows process query timed out or failed/,
  );
});

test("running-app query rejects malformed output instead of reporting zero windows", async () => {
  await assert.rejects(
    system.listRunningApps({}, { platform: "win32", runImpl: async () => "not json" }),
    /returned unreadable data/,
  );
});

test("window inventory preserves multiple windows per process and minimized state", async () => {
  const rows = [
    { Id: 42, ProcessName: "msedge", MainWindowTitle: "First page", Minimized: false },
    { Id: 42, ProcessName: "msedge", MainWindowTitle: "Second page", Minimized: true },
  ];
  const result = await system.listRunningApps({}, { platform: "win32", runImpl: async () => JSON.stringify(rows) });
  assert.equal(result.count, 2);
  assert.deepEqual(result.windows.map(w => w.minimized), [false, true]);
  for (const output of ["", "null", "{}", '[{"Id":2}]']) {
    await assert.rejects(system.listRunningApps({}, { platform: "win32", runImpl: async () => output }), /unreadable data/);
  }
});

test("closing an application reports process-control failures", async () => {
  let received;
  const result = await system.closeApp({ app: "Notepad" }, {
    platform: "win32",
    runImpl: async (command, args, options) => { received = { command, args, options }; return "OK"; },
  });
  assert.deepEqual(result, { closed: "Notepad", verified: true, mode: "graceful" });
  assert.equal(received.command, "powershell.exe");
  assert.equal(received.options.timeout, 10_000);
  assert.match(received.args.at(-1), /CloseMainWindow\(\)/);
  assert.match(received.args.at(-1), /may have unsaved changes/);
  assert.doesNotMatch(received.args.at(-1), /taskkill|Stop-Process -Force/);
  await assert.rejects(system.closeApp({ app: "Notepad" }, {
    platform: "win32",
    runImpl: async () => { throw new Error("The app wasn't running"); },
  }), /could not close Notepad/);
});

test("Unix app close targets an exact process name and does not claim the exit was verified", async () => {
  let received;
  const result = await system.closeApp({ app: "test-process" }, {
    platform: "linux",
    runImpl: async (command, args, options) => { received = { command, args, options }; return ""; },
  });
  assert.deepEqual(result, { closeRequested: true, app: "test-process", verified: false, mode: "graceful" });
  assert.equal(received.command, "pkill");
  assert.deepEqual(received.args, ["-i", "-x", "test-process"]);
  assert.equal(received.options.timeout, 10_000);
});

test("system power dispatches only the matching platform command and rejects unsupported systems", async () => {
  const calls = [];
  const runImpl = async (command, args) => {
    calls.push({ command, args });
    return "accepted";
  };

  for (const [action, args] of [
    ["shutdown", ["/s", "/t", "5"]],
    ["restart", ["/r", "/t", "5"]],
  ]) {
    assert.deepEqual(await system.systemPower({ action }, { platform: "win32", runImpl }), { power: action });
    assert.deepEqual(calls.at(-1), { command: "shutdown", args });
  }
  assert.deepEqual(await system.systemPower({ action: "sleep" }, { platform: "win32", runImpl }), { power: "sleep" });
  assert.deepEqual(calls.at(-1), {
    command: "rundll32.exe",
    args: ["powrprof.dll,SetSuspendState", "0,1,0"],
  });

  assert.deepEqual(await system.systemPower({ action: "restart" }, { platform: "darwin", runImpl }), { power: "restart" });
  assert.deepEqual(calls.at(-1), { command: "osascript", args: ["-e", 'tell app "System Events" to restart'] });
  assert.deepEqual(await system.systemPower({ action: "sleep" }, { platform: "linux", runImpl }), { power: "sleep" });
  assert.deepEqual(calls.at(-1), { command: "systemctl", args: ["suspend"] });

  const callCount = calls.length;
  await assert.rejects(system.systemPower({ action: "shutdown" }, { platform: "freebsd", runImpl }), /not supported on freebsd/);
  await assert.rejects(system.systemPower({ action: "hibernate" }, { platform: "linux", runImpl }), /action must be one of/);
  assert.equal(calls.length, callCount, "invalid or unsupported requests must not reach an OS command");

  await assert.rejects(system.systemPower({ action: "shutdown" }, {
    platform: "linux",
    runImpl: async () => { throw new Error("permission denied"); },
  }), /permission denied/);
});

test("volume control rejects unsupported platforms and non-finite values", async () => {
  let received;
  const result = await system.setVolume({ level: 45 }, {
    platform: "win32",
    runImpl: async (command, args, options) => { received = { command, args, options }; return "0.45"; },
  });
  assert.deepEqual(result, { volume: 45, requestedVolume: 45, approximate: false, verified: true });
  assert.equal(received.command, "powershell.exe");
  assert.equal(received.options.timeout, 45_000);
  assert.match(received.args.at(-1), /SetVolume\(0\.45\)/);
  assert.match(received.args.at(-1), /GetVolume\(\)/);
  await assert.rejects(system.setVolume({ level: 45 }, {
    platform: "win32",
    runImpl: async () => "OK",
  }), /valid output-volume readback/);
  const mute = await system.setVolume({ mute: true }, {
    platform: "linux",
    runImpl: async (command, args) => { received = { command, args }; return "OK"; },
  });
  assert.deepEqual(mute, { muted: true, verified: false });
  assert.deepEqual(received, { command: "amixer", args: ["-D", "pulse", "sset", "Master", "mute"] });
  const windowsMute = await system.setVolume({ mute: true }, {
    platform: "win32",
    runImpl: async (command, args, options) => { received = { command, args, options }; return "true"; },
  });
  assert.deepEqual(windowsMute, { muted: true, verified: true });
  assert.match(received.args.at(-1), /SetMute\(\$true\).*GetMute\(\)/);
  await assert.rejects(system.setVolume({ mute: true }, {
    platform: "win32",
    runImpl: async () => "false",
  }), /did not confirm the requested muted state/);
  await assert.rejects(system.setVolume({ mute: false }, {
    platform: "win32",
    runImpl: async () => "",
  }), /did not confirm the requested unmuted state/);
  await assert.rejects(system.setVolume({ level: 35 }, { platform: "freebsd" }), /not supported on freebsd/);
  await assert.rejects(system.setVolume({ level: Number.POSITIVE_INFINITY }, { platform: "win32" }), /finite number/);
  await assert.rejects(system.setVolume({}, { platform: "win32" }), /Provide a volume level/);
  await assert.rejects(system.setVolume({ level: 30, mute: true }, { platform: "win32" }), /either a mute state or a volume level/);
});

test("relative Windows volume changes read back the resulting output level", async () => {
  let received;
  const result = await system.adjustVolume({ delta: 15 }, {
    platform: "win32",
    runImpl: async (command, args, options) => {
      received = { command, args, options };
      return "0.65";
    },
  });
  assert.deepEqual(result, { volume: 65, adjustedBy: null, verified: true });
  assert.equal(received.command, "powershell.exe");
  assert.equal(received.options.timeout, 45_000);
  assert.match(received.args.at(-1), /AdjustVolume\(0\.15\)/);
});

test("relative volume reports an unverified request instead of failing after an accepted OS command", async () => {
  const result = await system.adjustVolume({ delta: 8 }, {
    platform: "win32",
    runImpl: async () => "",
  });
  assert.deepEqual(result, { volume: null, adjustedBy: null, requestedDelta: 8, verified: false });
});

test("relative macOS volume changes clamp and verify the resulting output level", async () => {
  let received;
  const result = await system.adjustVolume({ delta: 15 }, {
    platform: "darwin",
    runImpl: async (command, args, options) => {
      received = { command, args, options };
      return "output volume: 100, input volume: 0, alert volume: 100, output muted:false";
    },
  });
  assert.deepEqual(result, { volume: 100, adjustedBy: null, verified: true });
  assert.equal(received.command, "osascript");
  assert.match(received.args[1], /currentVolume \+ 15/);
  assert.match(received.args[1], /targetVolume > 100/);
});

test("relative Linux volume changes honor the requested delta and report the applied change", async () => {
  const calls = [];
  const mixerOutput = (volume) => `Simple mixer control 'Master',0\n  Front Left: Playback 32768 [${volume}%] [-20.00dB] [on]\n  Front Right: Playback 32768 [${volume}%] [-20.00dB] [on]`;
  const result = await system.adjustVolume({ delta: 15 }, {
    platform: "linux",
    runImpl: async (command, args) => {
      calls.push([command, args]);
      return args[2] === "sget" ? mixerOutput(95) : mixerOutput(100);
    },
  });
  assert.deepEqual(result, { volume: 100, adjustedBy: 5, verified: true, approximate: false });
  assert.deepEqual(calls, [
    ["amixer", ["-D", "pulse", "sget", "Master"]],
    ["amixer", ["-D", "pulse", "sset", "Master", "15%+"]],
  ]);
});

test("relative volume rejects missing, out-of-range, and unsupported requests", async () => {
  await assert.rejects(system.adjustVolume({}, { platform: "win32" }), /delta must be a finite number/);
  await assert.rejects(system.adjustVolume({ delta: 101 }, { platform: "win32" }), /from -100 to 100/);
  await assert.rejects(system.adjustVolume({ delta: 10 }, { platform: "freebsd" }), /not supported on freebsd/);
});

test("media controls surface command failure and reject actions that cannot be performed", async () => {
  let script;
  const result = await system.mediaControl({ action: "next" }, {
    platform: "win32",
    runImpl: async (_command, args) => {
      script = args.at(-1);
      return JSON.stringify({ ok: true, accepted: true, code: "MEDIA_ACTION_VERIFIED", action: "next", appId: "Spotify", before: "Playing", after: "Playing", verified: true });
    },
  });
  assert.deepEqual(result, { success: true, accepted: true, verified: true, action: "next", player: "Spotify", playbackStatus: "Playing" });
  assert.match(script, /TrySkipNextAsync\(\)/);
  assert.match(script, /GetCurrentSession\(\)/);
  assert.match(script, /TryGetMediaPropertiesAsync\(\)/);
  assert.match(script, /MEDIA_ACTION_UNVERIFIED/);
  assert.match(script, /Get-SiaTrackIdentity/);
  await assert.rejects(system.mediaControl({ action: "play_pause" }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ ok: false, code: "NO_MEDIA_SESSION" }),
  }), /No active Windows media player/);
  await assert.rejects(system.mediaControl({ action: "next" }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ ok: false, accepted: true, code: "MEDIA_ACTION_UNVERIFIED" }),
  }), /accepted the media request.*Check the player before retrying/i);
  await assert.rejects(system.mediaControl({ action: "next" }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ ok: false, code: "MEDIA_ACTION_REJECTED" }),
  }), /media player rejected the request/i);
  await assert.rejects(system.mediaControl({ action: "next" }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ ok: false, accepted: true, code: "MEDIA_CONTROL_UNAVAILABLE" }),
  }), /Check playback before retrying/i);
  await assert.rejects(system.mediaControl({ action: "play_pause" }, {
    platform: "win32",
    runImpl: async () => "OK",
  }), /unreadable media-control result/);

  await assert.rejects(system.mediaControl({ action: "play_pause" }, {
    platform: "win32",
    runImpl: async () => { throw new Error("PowerShell failed"); },
  }), /PowerShell failed/);
  await assert.rejects(system.mediaControl({ action: "rewind" }, { platform: "win32" }), /action must be one of/);
  await assert.rejects(system.mediaControl({ action: "stop" }, { platform: "darwin", runImpl: async () => "" }), /not supported/);
});

test("window controls verify the target and report native command failures", async () => {
  let script;
  const result = await system.windowControl({ action: "maximize", title: "Satnam's SIA" }, {
    platform: "win32",
    runImpl: async (_command, args) => { script = args.at(-1); return "OK"; },
  });
  assert.equal(result.success, true);
  assert.match(script, /\$title = 'Satnam''s SIA'/);
  assert.match(script, /No open window matched/);
  assert.match(script, /FindTopLevelWindow\(\$title\)/);
  assert.match(script, /EnumWindows\(EnumWindowsCallback callback/);
  assert.match(script, /ShowWindowAsync/);
  assert.match(script, /IsZoomed/);

  let closeScript;
  const closed = await system.windowControl({ action: "close", title: "Notepad" }, {
    platform: "win32",
    runImpl: async (_command, args) => { closeScript = args.at(-1); return "OK"; },
  });
  assert.deepEqual(closed, { success: true, action: "close", target: "Notepad", verified: true });
  assert.match(closeScript, /PostMessage\(\$hwnd, 0x0010/);
  assert.match(closeScript, /target window is still open/);
  assert.doesNotMatch(closeScript, /Stop-Process -Force|taskkill/);

  let minimizeScript;
  await system.windowControl({ action: "minimize" }, {
    platform: "win32",
    runImpl: async (_command, args) => { minimizeScript = args.at(-1); return "OK"; },
  });

  if (process.platform === "win32") {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sia-window-script-"));
    try {
      const scriptPaths = [];
      for (const [name, content] of [["maximize", script], ["close", closeScript], ["minimize", minimizeScript]]) {
        const tempScript = path.join(tempDir, `${name}.ps1`);
        fs.writeFileSync(tempScript, content, "utf8");
        scriptPaths.push(tempScript);
      }
      const pathsLiteral = scriptPaths.map((file) => `'${file.replace(/'/g, "''")}'`).join(",");
      const parseCommand = `$scriptFiles = @(${pathsLiteral}); foreach ($scriptFile in $scriptFiles) { $tokens=$null; $errors=$null; [System.Management.Automation.Language.Parser]::ParseFile($scriptFile, [ref]$tokens, [ref]$errors) | Out-Null; if ($errors.Count -gt 0) { $errors | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 } }`;
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", parseCommand], { stdio: "pipe" });
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  await assert.rejects(system.windowControl({ action: "minimize" }, {
    platform: "win32",
    runImpl: async () => { throw new Error("No active window"); },
  }), /No active window/);
  await assert.rejects(system.windowControl({ action: "teleport" }, { platform: "win32" }), /action must be one of/);

  const unsupported = await system.windowControl({ action: "maximize" }, { platform: "darwin" });
  assert.equal(unsupported.success, false);
  assert.match(unsupported.error, /not supported/);
  const macMinimize = await system.windowControl({ action: "minimize" }, { platform: "darwin" });
  assert.equal(macMinimize.success, false, "macOS hide-all must not be reported as minimizing one window");
});

test("Windows minimize waits for a verified state and allows slow PowerShell startup", async () => {
  let script;
  let options;
  const result = await system.windowControl({ action: "minimize" }, {
    platform: "win32",
    runImpl: async (_command, args, runOptions) => {
      script = args.at(-1);
      options = runOptions;
      return "OK";
    },
  });
  assert.equal(result.success, true);
  assert.equal(result.verified, true);
  assert.equal(options.timeout, 30_000);
  assert.match(script, /GetForegroundWindow\(\)/);
  assert.match(script, /ShowWindowAsync\(\$hwnd, 6\)/);
  assert.match(script, /IsWindow\(\$hwnd\)/);
  assert.match(script, /ShowWindowAsync returns the window's \*previous visibility\*/);
  assert.doesNotMatch(script, /if \(-not \$requestStarted\)/);
  assert.match(script, /AddSeconds\(3\)/);
  assert.match(script, /IsIconic\(\$hwnd\)/);
  assert.match(script, /Windows did not minimize the target window/);
});

test("Windows restore only succeeds after the target window is visible and no longer minimized", async () => {
  let script;
  const result = await system.windowControl({ action: "restore", title: "Calculator" }, {
    platform: "win32",
    runImpl: async (_command, args) => { script = args.at(-1); return "OK"; },
  });
  assert.equal(result.success, true);
  assert.equal(result.action, "restore");
  assert.equal(result.target, "Calculator");
  assert.equal(result.verified, true);
  assert.match(script, /ShowWindowAsync\(\$hwnd, 9\)/);
  assert.match(script, /FindTopLevelWindow\(\$title\)/);
  assert.match(script, /Get-Process -ErrorAction SilentlyContinue/);
  assert.match(script, /MainWindowTitle\.IndexOf\(\$title, \[StringComparison\]::OrdinalIgnoreCase\)/);
  assert.match(script, /IsIconic\(\$hwnd\)/);
  assert.match(script, /IsWindowVisible\(\$hwnd\)/);
  assert.match(script, /Windows did not restore the target window to a visible state/);
});

test("workstation lock returns failure instead of reporting a silent lock", async () => {
  let script;
  let options;
  const result = await system.lockWorkstation({}, {
    platform: "win32",
    runImpl: async (_command, args, runOptions) => { script = args.at(-1); options = runOptions; return "OK"; },
  });
  assert.deepEqual(result, { success: true, requestAccepted: true, verified: false });
  assert.equal(options.timeout, 30_000);
  assert.match(script, /LockWorkStation\(\)/);
  assert.match(script, /Windows refused the lock request/);
  assert.match(script, /GetCurrentProcess\(\)\.SessionId -eq 0/);
  assert.match(script, /outside the signed-in Windows desktop/);

  await assert.rejects(system.lockWorkstation({}, {
    platform: "win32",
    runImpl: async () => { throw new Error("Access denied"); },
  }), /Access denied/);
  await assert.rejects(system.lockWorkstation({}, { platform: "darwin" }), /not supported/);
});

test("brightness accepts zero and does not call failed commands successful", async () => {
  let script;
  const result = await system.setBrightness({ percent: 0 }, {
    platform: "win32",
    runImpl: async (_command, args) => {
      script = args.at(-1);
      return JSON.stringify({ success: true, code: "BRIGHTNESS_VERIFIED", brightness: 0, requestedBrightness: 0 });
    },
  });
  assert.equal(result.success, true);
  assert.equal(result.brightness, 0);
  assert.equal(result.requestedBrightness, 0);
  assert.equal(result.verified, true);
  assert.match(script, /\.ReturnValue/);
  assert.match(script, /CurrentBrightness/);
  assert.match(script, /\$monitor\.Level/);
  await assert.rejects(system.setBrightness({ percent: Number.NaN }, { platform: "win32" }), /percent must be a number/);

  const failed = await system.setBrightness({ percent: 45 }, {
    platform: "win32",
    runImpl: async () => { throw new Error("Monitor command failed"); },
  });
  assert.equal(failed.success, false);
  assert.equal(failed.brightness, null);
  assert.equal(failed.requestedBrightness, 45);
  assert.equal(failed.verified, false);
  assert.match(failed.error, /could not confirm/);

  const rejected = await system.setBrightness({ percent: 55 }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ success: false, code: "WMI_REJECTED", returnValue: 5 }),
  });
  assert.equal(rejected.success, false);
  assert.equal(rejected.verified, false);
  assert.equal(rejected.returnValue, 5);
  assert.match(rejected.error, /rejected/);

  const unchanged = await system.setBrightness({ percent: 60 }, {
    platform: "win32",
    runImpl: async () => JSON.stringify({ success: false, code: "BRIGHTNESS_UNVERIFIED", brightness: 59 }),
  });
  assert.equal(unchanged.success, false);
  assert.equal(unchanged.brightness, 59);
  assert.equal(unchanged.verified, false);
});

function fakeChild(exitCode = 0) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  const received = [];
  child.stdin.on("data", (chunk) => received.push(chunk));
  process.nextTick(() => child.emit("close", exitCode));
  child.received = received;
  return child;
}

test("clipboard controls verify reads, writes, and clears", async () => {
  const expectedText = "  copied text\n";
  const read = await system.clipboardControl({ action: "read" }, {
    platform: "win32",
    runImpl: async (_command, args) => {
      assert.match(args.at(-1), /ToBase64String/);
      return Buffer.from(expectedText, "utf8").toString("base64");
    },
  });
  assert.deepEqual(read, { success: true, action: "get", text: expectedText });

  let child;
  const copied = await system.clipboardControl({ action: "copy", text: "safe text" }, {
    platform: "win32",
    spawnImpl: () => { child = fakeChild(0); return child; },
  });
  assert.equal(copied.success, true);
  assert.equal(Buffer.concat(child.received).toString("utf8"), "safe text");

  await assert.rejects(system.clipboardControl({ action: "clear" }, {
    platform: "win32",
    spawnImpl: () => fakeChild(1),
  }), /clip.exe exited with code 1/);
  await assert.rejects(system.clipboardControl({ action: "get" }, {
    platform: "win32",
    runImpl: async () => { throw new Error("Clipboard unavailable"); },
  }), /Clipboard unavailable/);
  const macRead = await system.clipboardControl({ action: "get" }, {
    platform: "darwin",
    runRawImpl: async () => expectedText,
  });
  assert.equal(macRead.text, expectedText);
  await assert.rejects(system.clipboardControl({ action: "paste" }, { platform: "win32" }), /action must be one of/);
});
