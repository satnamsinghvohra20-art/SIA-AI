const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { createPowerShellRunner } = require("../server/deviceControl/powershellRunner");

function fakeSpawnFactory({ respond = () => true } = {}) {
  const children = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    child.command = command;
    child.args = args;
    child.options = options;
    child.killed = false;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString().split("\n").filter(Boolean)) {
          const id = line.match(/\$siaRequestId = '([^']+)'/)?.[1];
          const script = line.match(/FromBase64String\('([^']+)'\)/)?.[1];
          assert.ok(id && script, "PowerShell command should contain its request id and encoded script");
          const request = { id, script };
          child.requests ||= [];
          child.requests.push(request);
          if (!respond(request, child)) continue;
          const output = Buffer.from(request.script, "base64").toString("utf8");
          const payload = Buffer.from(output, "utf8").toString("base64");
          setImmediate(() => child.stdout.write(`SIA_RESPONSE|${request.id}|OK|${payload}\r\n`));
        }
        callback();
      },
    });
    child.kill = () => {
      child.killed = true;
      child.exitCode = 1;
      setImmediate(() => child.emit("exit", 1, null));
      return true;
    };
    children.push(child);
    setImmediate(() => child.stdout.write("SIA_READY\r\n"));
    return child;
  };
  return { spawnImpl, children };
}

test("persistent PowerShell serializes commands and reuses one warm process", async () => {
  const fake = fakeSpawnFactory();
  const runner = createPowerShellRunner({ platform: "win32", spawnImpl: fake.spawnImpl });
  try {
    const first = await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Write-Output 'first'"]);
    const second = await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Write-Output 'second'"]);

    assert.equal(first, "Write-Output 'first'");
    assert.equal(second, "Write-Output 'second'");
    assert.equal(fake.children.length, 1);
    assert.equal(fake.children[0].requests.length, 2);
    assert.equal(fake.children[0].command, "powershell.exe");
    assert.deepEqual(fake.children[0].options.stdio, ["pipe", "pipe", "pipe"]);
  } finally {
    runner.close();
  }
});

test("persistent PowerShell gives Add-Type classes, enums, and interfaces unique names per command", async () => {
  const fake = fakeSpawnFactory();
  const runner = createPowerShellRunner({ platform: "win32", spawnImpl: fake.spawnImpl });
  try {
    const source = "Add-Type -TypeDefinition @'\npublic enum AudioFlow { Render }\npublic interface IAudioEndpoint { }\npublic struct AudioVolume { public int Value; }\npublic class WindowProbe { public AudioFlow Flow; public IAudioEndpoint Endpoint; public AudioVolume Volume; }\n'@; [WindowProbe]::new()";
    await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", source]);
    await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", source]);

    const scripts = fake.children[0].requests.map((request) => Buffer.from(request.script, "base64").toString("utf8"));
    assert.match(scripts[0], /class SiaCommand_[a-f0-9]+_WindowProbe/);
    assert.match(scripts[0], /enum SiaCommand_[a-f0-9]+_AudioFlow/);
    assert.match(scripts[0], /interface SiaCommand_[a-f0-9]+_IAudioEndpoint/);
    assert.match(scripts[0], /struct SiaCommand_[a-f0-9]+_AudioVolume/);
    assert.match(scripts[0], /SiaCommand_[a-f0-9]+_AudioFlow Flow/);
    assert.match(scripts[0], /SiaCommand_[a-f0-9]+_IAudioEndpoint Endpoint/);
    assert.match(scripts[0], /SiaCommand_[a-f0-9]+_AudioVolume Volume/);
    assert.match(scripts[0], /\[SiaCommand_[a-f0-9]+_WindowProbe\]::new\(\)/);
    assert.notEqual(scripts[0], scripts[1]);
  } finally {
    runner.close();
  }
});

test("STA and exit-dependent PowerShell commands keep the one-off execution path", async () => {
  const fake = fakeSpawnFactory();
  const calls = [];
  const runner = createPowerShellRunner({
    platform: "win32",
    spawnImpl: fake.spawnImpl,
    execFileImpl: (command, args, options, callback) => {
      calls.push({ command, args, options });
      callback(null, "one-off\r\n", "");
    },
  });

  const sta = await runner.run("powershell.exe", ["-Sta", "-NoProfile", "-Command", "Write-Output 'clipboard'"]);
  const exits = await runner.run("powershell.exe", ["-NoProfile", "-Command", "if ($true) { exit }"]);
  assert.equal(sta, "one-off");
  assert.equal(exits, "one-off");
  assert.equal(calls.length, 2);
  assert.equal(fake.children.length, 0);
});

test("timed out persistent commands reject and the next command starts a clean session", async () => {
  const fake = fakeSpawnFactory({ respond: (request) => !Buffer.from(request.script, "base64").toString("utf8").includes("hang") });
  const runner = createPowerShellRunner({ platform: "win32", spawnImpl: fake.spawnImpl });
  try {
    await assert.rejects(
      runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "hang"], { timeout: 10 }),
      /timed out after 10 ms/,
    );
    const result = await runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Write-Output 'retry'"]);
    assert.equal(result, "Write-Output 'retry'");
    assert.equal(fake.children.length, 2);
  } finally {
    runner.close();
  }
});
