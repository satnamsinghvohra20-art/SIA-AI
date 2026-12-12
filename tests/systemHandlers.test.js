const test = require("node:test");
const assert = require("node:assert/strict");

const system = require("../server/deviceControl/handlers/system");

test("running-app query allows slow Windows PowerShell startup and parses one result", async () => {
  let options;
  const result = await system.listRunningApps({}, {
    runImpl: async (_command, _args, receivedOptions) => {
      options = receivedOptions;
      return JSON.stringify({ Id: 42, ProcessName: "CalculatorApp", MainWindowTitle: "Calculator" });
    },
  });

  assert.equal(options.timeout, 18_000);
  assert.equal(result.success, true);
  assert.equal(result.count, 1);
  assert.deepEqual(result.windows, [{ pid: 42, name: "CalculatorApp", title: "Calculator" }]);
});

test("running-app query surfaces a timeout instead of reporting zero windows", async () => {
  await assert.rejects(
    system.listRunningApps({}, { runImpl: async () => { throw new Error("ETIMEDOUT"); } }),
    /Windows process query timed out or failed/,
  );
});

test("running-app query rejects malformed output instead of reporting zero windows", async () => {
  await assert.rejects(
    system.listRunningApps({}, { runImpl: async () => "not json" }),
    /returned unreadable data/,
  );
});
