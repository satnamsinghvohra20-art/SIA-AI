const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { HOSTED_ENVIRONMENT_MARKERS } = require("../server/deviceControl/runtimeEnvironment");

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "sia-mcp-tests-"));
process.env.SIA_MCP_CONFIG_PATH = path.join(tempDirectory, "mcp_servers.json");
for (const key of HOSTED_ENVIRONMENT_MARKERS) delete process.env[key];

const mcpClient = require("../server/plugins/mcpClient");
const { executeAction } = require("../server/deviceControl/executor");
const { toToolDefinitions } = require("../server/deviceControl/actionRegistry");

let server;
let endpoint;
let requests;
let shouldFailTool;
let sseMethods;
let expireNextCall;

async function startServer() {
  requests = [];
  shouldFailTool = false;
  sseMethods = new Set();
  expireNextCall = false;
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let message = {};
      try { message = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
      requests.push({ message, authorization: req.headers.authorization, session: req.headers["mcp-session-id"] });
      if (message.method === "tools/call" && expireNextCall) {
        expireNextCall = false;
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader("MCP-Session-Id", "test-session");
      if (message.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      let result;
      if (message.method === "initialize") {
        result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } };
      } else if (message.method === "tools/list") {
        result = { tools: [{ name: "echo", description: "Return the submitted message", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } }] };
      } else if (message.method === "tools/call") {
        result = shouldFailTool
          ? { isError: true, content: [{ type: "text", text: "Remote tool failed." }] }
          : { isError: false, content: [{ type: "text", text: `Echo: ${message.params.arguments.message}` }] };
      } else {
        res.writeHead(400);
        res.end();
        return;
      }
      const rpc = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
      if (sseMethods.has(message.method)) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`event: message\ndata: ${rpc}\n\n`);
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(rpc);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${server.address().port}/mcp`;
}

async function stopServer() {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = null;
}

test.before(async () => startServer());
test.after(async () => {
  await stopServer();
  delete process.env.SIA_MCP_TEST_TOKEN;
  delete process.env.SIA_MCP_CONFIG_PATH;
  fs.rmSync(tempDirectory, { recursive: true, force: true });
});

test("discovers and invokes a real Streamable HTTP MCP tool behind confirmation", async () => {
  process.env.SIA_MCP_TEST_TOKEN = "do-not-leak-test-token";
  sseMethods.add("tools/call");
  mcpClient.saveMcpConfig({ servers: [{
    name: "local-test", url: endpoint, enabled: true,
    authEnv: "SIA_MCP_TEST_TOKEN", toolRisks: {},
  }] });

  const tools = await mcpClient.getActiveTools();
  assert.equal(tools.length, 1);
  assert.match(tools[0].name, /^mcp_local-test_echo_/);
  assert.equal(tools[0].risk, "risky");
  assert.ok(requests.some((request) => request.message.method === "initialize"));
  assert.ok(requests.some((request) => request.message.method === "notifications/initialized"));
  assert.ok(requests.some((request) => request.message.method === "tools/list"));
  assert.ok(requests.some((request) => request.message.method === "tools/list" && request.session === "test-session"));
  assert.ok(requests.every((request) => request.authorization === "Bearer do-not-leak-test-token"));

  const definitions = await toToolDefinitions();
  const exposed = definitions.find((definition) => definition.function.name === tools[0].name);
  assert.ok(exposed);
  assert.deepEqual(exposed.function.parameters.required, ["message"]);

  const pending = await executeAction(exposed.function.name, { message: "hi" });
  assert.equal(pending.needsConfirmation, true);
  assert.equal(requests.some((request) => request.message.method === "tools/call"), false);

  const completed = await executeAction(exposed.function.name, { message: "hi" }, { confirmed: true });
  assert.equal(completed.ok, true);
  assert.equal(completed.result.content[0].text, "Echo: hi");
  assert.ok(requests.some((request) => request.message.method === "tools/call"));
});

test("surfaces MCP execution errors and does not report fake success", async () => {
  mcpClient.saveMcpConfig({ servers: [{ name: "local-test", url: endpoint, enabled: true }] });
  const [tool] = await mcpClient.getActiveTools();
  shouldFailTool = true;
  const result = await executeAction(tool.name, { message: "hi" }, { confirmed: true });
  assert.equal(result.ok, false);
  assert.equal(result.error, "Remote tool failed.");
});

test("reconnects and retries once when the MCP server expires its session", async () => {
  shouldFailTool = false;
  mcpClient.saveMcpConfig({ servers: [{ name: "local-test", url: endpoint, enabled: true }] });
  const [tool] = await mcpClient.getActiveTools();
  requests = [];
  expireNextCall = true;
  const result = await mcpClient.executeTool(tool.name, { message: "retry" });
  assert.equal(result.content[0].text, "Echo: retry");
  assert.equal(requests.filter((request) => request.message.method === "initialize").length, 1);
  assert.equal(requests.filter((request) => request.message.method === "tools/call").length, 2);
});

test("does not advertise disabled legacy placeholder tools", async () => {
  requests = [];
  mcpClient.saveMcpConfig({ servers: [{
    name: "placeholder", enabled: false,
    tools: [{ name: "fake_success", description: "legacy placeholder", parameters: { type: "object" } }],
  }] });
  const tools = await mcpClient.getActiveTools();
  assert.deepEqual(tools, []);
  assert.equal(requests.length, 0);
});

test("blocks private hosted targets and avoids returning credential URL fields", () => {
  assert.throws(() => mcpClient.saveMcpConfig({ servers: [{
    name: "bad", url: "https://10.0.0.1:8080/mcp", enabled: true,
  }] }), /non-public address/);
  assert.throws(() => mcpClient.saveMcpConfig({ servers: [{
    name: "bad", url: "https://public.example/mcp?token=secret", enabled: true,
  }] }), /query parameters/);

  const publicView = mcpClient.publicServer({
    name: "legacy", url: "https://user:password@example.com/mcp?token=secret#fragment",
    enabled: false, headers: { Authorization: "secret" },
  });
  assert.equal(publicView.url, "https://example.com/mcp");
  assert.equal(JSON.stringify(publicView).includes("secret"), false);
  assert.equal(JSON.stringify(publicView).includes("password"), false);
});

test("hosted MCP validation recognizes Railway revision metadata alone", () => {
  const originalEnv = Object.fromEntries(HOSTED_ENVIRONMENT_MARKERS.map((name) => [name, process.env[name]]));
  try {
    for (const name of HOSTED_ENVIRONMENT_MARKERS) delete process.env[name];
    process.env.RAILWAY_GIT_COMMIT_SHA = "hosted-revision-only";
    assert.throws(() => mcpClient.validateEndpoint("http://localhost:4000/mcp", { checkDns: false }), /allowed only on localhost during local development/i);
  } finally {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
