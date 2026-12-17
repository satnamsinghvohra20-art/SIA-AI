const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const handlerPath = require.resolve("../server/deviceControl/handlers/scripts");

const original = { exec: childProcess.exec, execFile: childProcess.execFile };
function restore() {
  childProcess.exec = original.exec;
  childProcess.execFile = original.execFile;
  delete require.cache[handlerPath];
}

test("script handler lists only files with supported script extensions", async (t) => {
  t.after(restore);
  const handler = require(handlerPath);
  const scripts = await handler.listScripts();
  assert.ok(scripts.includes("hello.sh"));
  assert.ok(scripts.every((file) => [".sh", ".py", ".js", ".ps1"].includes(require("node:path").extname(file))));
});

test("script handler returns bounded results from mocked host commands", async (t) => {
  const calls = [];
  t.after(restore);
  childProcess.exec = (command, options, callback) => {
    calls.push({ command, options });
    callback(null, "safe mock output", "");
  };
  childProcess.execFile = (command, args, options, callback) => {
    calls.push({ command, args, options });
    callback(null, "script output", "");
  };
  const handler = require(handlerPath);
  const result = await handler.runCommand({ command: "echo mock-only" });
  assert.equal(result.success, true);
  assert.equal(result.stdout, "safe mock output");
  assert.equal(calls[0].command, "echo mock-only");
  assert.equal(calls[0].options.shell, process.platform === "win32" ? "powershell.exe" : "/bin/bash");

  const scriptResult = await handler.runScript({ name: "hello", args: ["one", 2] });
  assert.deepEqual(scriptResult, { script: "hello", stdout: "script output" });
  assert.equal(calls[1].command, "bash");
  assert.deepEqual(calls[1].args.slice(1), ["one", "2"]);
});

test("script handler reports host-command failures without throwing", async (t) => {
  t.after(restore);
  childProcess.exec = (_command, _options, callback) => callback(new Error("mock process failed"), "partial", "mock error");
  const handler = require(handlerPath);
  const result = await handler.runCommand({ command: "mock-failure" });
  assert.equal(result.success, false);
  assert.equal(result.error, "mock process failed");
  assert.equal(result.stdout, "partial");
});
