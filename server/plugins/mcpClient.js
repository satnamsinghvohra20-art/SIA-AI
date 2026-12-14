const fs = require("fs");
const path = require("path");
const dns = require("dns").promises;
const http = require("http");
const https = require("https");
const net = require("net");
const { createHash, randomUUID } = require("crypto");
const { logStructuredEvent } = require("../structuredLogger");

const DATA_DIR = path.join(__dirname, "..", "..", "data");
const MCP_CONFIG_PATH = process.env.SIA_MCP_CONFIG_PATH || path.join(DATA_DIR, "mcp_servers.json");
const PROTOCOL_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TOOLS = 200;
const MAX_PAGES = 20;
const DEFAULT_TIMEOUT_MS = 15_000;
const activeTools = new Map();
const connections = new Map();
const serverStatuses = new Map();

function emptyConfig() {
  return { servers: [] };
}

function readConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, "utf8"));
    return { servers: Array.isArray(value?.servers) ? value.servers : [] };
  } catch (error) {
    if (error?.code !== "ENOENT") {
      logStructuredEvent("mcp.config", { action: "read", status: "failed", code: error?.code || "MCP_CONFIG_READ_FAILED" });
    }
    return emptyConfig();
  }
}

function normalizeServer(server) {
  if (!server || typeof server !== "object" || Array.isArray(server)) throw new Error("Each MCP server must be an object.");
  const name = typeof server.name === "string" ? server.name.trim() : "";
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw new Error("MCP server name must use letters, numbers, dots, underscores, or hyphens.");
  const url = typeof server.url === "string" ? server.url.trim() : "";
  const enabled = server.enabled === true;
  const parsed = !url && !enabled ? null : validateEndpoint(url, { checkDns: false });
  const authEnv = typeof server.authEnv === "string" ? server.authEnv.trim() : "";
  if (authEnv && !/^SIA_MCP_[A-Z0-9_]{1,120}$/.test(authEnv)) throw new Error("MCP authEnv must use a dedicated SIA_MCP_* environment variable.");
  const authHeader = typeof server.authHeader === "string" ? server.authHeader.trim() : "Authorization";
  if (!/^(authorization|x-[a-z0-9-]{1,64})$/i.test(authHeader)) throw new Error("MCP authHeader must be Authorization or an x-* header.");
  const authScheme = typeof server.authScheme === "string" ? server.authScheme.trim() : "Bearer";
  if (authScheme.length > 32 || /[\r\n]/.test(authScheme)) throw new Error("MCP authScheme is invalid.");
  const description = typeof server.description === "string" ? server.description.slice(0, 500) : "";
  const toolRisks = {};
  if (server.toolRisks && typeof server.toolRisks === "object" && !Array.isArray(server.toolRisks)) {
    for (const [toolName, risk] of Object.entries(server.toolRisks)) {
      if (toolName.length <= 128 && (risk === "safe" || risk === "risky")) toolRisks[toolName] = risk;
    }
  }
  const timeoutMs = Number.isInteger(server.timeoutMs) ? Math.max(1000, Math.min(server.timeoutMs, 30_000)) : DEFAULT_TIMEOUT_MS;
  return { name, url: parsed?.toString() || "", enabled, description, authEnv, authHeader, authScheme, toolRisks, timeoutMs };
}

function validateEndpoint(value, { checkDns = true } = {}) {
  let url;
  try { url = new URL(value); } catch { throw new Error("MCP server URL must be a valid absolute URL."); }
  if (!new Set(["https:", "http:"]).has(url.protocol)) throw new Error("MCP servers must use HTTPS. HTTP is allowed only for a local MCP server during local development.");
  if (url.username || url.password || url.hash || url.search) throw new Error("MCP URL must not contain credentials, query parameters, or a fragment. Configure credentials with authEnv.");
  const hostname = cleanHostname(url.hostname);
  const ipVersion = net.isIP(hostname);
  const isLoopbackHost = hostname === "localhost" || hostname === "::1" || (ipVersion === 4 && hostname.startsWith("127."));
  if (url.protocol === "http:" && (!isLoopbackHost || isHostedRuntime())) {
    throw new Error("HTTP MCP endpoints are allowed only on localhost during local development. Use HTTPS for hosted MCP servers.");
  }
  if (checkDns && isLoopbackHost && isHostedRuntime()) throw new Error("Hosted MCP servers cannot target localhost or this machine.");
  if (ipVersion && !isLoopbackHost && !isPublicIp(hostname)) throw new Error("MCP server URL resolves to a non-public address and is blocked.");
  if (checkDns && ipVersion) return { url, addresses: [{ address: hostname, family: ipVersion }] };
  if (checkDns && !ipVersion) return dns.lookup(hostname, { all: true, verbatim: true }).then((entries) => {
    const addressAllowed = isLoopbackHost
      ? entries.every((entry) => isLoopbackIp(entry.address))
      : entries.every((entry) => isPublicIp(entry.address));
    if (!entries.length || !addressAllowed) throw new Error("MCP server URL resolves to a non-public address and is blocked.");
    return { url, addresses: entries };
  });
  return url;
}

function cleanHostname(hostname) {
  return String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
}

function isPublicIp(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a, b, c] = parts;
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower.startsWith("::ffff:") || lower === "::" || lower === "::1") return false;
    const first = parseInt(lower.split(":")[0] || "0", 16);
    if (first < 0x2000 || first > 0x3fff) return false;
    if (/^2001:db8(?::|$)/.test(lower)) return false;
    return true;
  }
  return false;
}

function isLoopbackIp(address) {
  const version = net.isIP(address);
  if (version === 4) return Number(address.split(".")[0]) === 127;
  return version === 6 && address.toLowerCase() === "::1";
}

function isHostedRuntime() {
  return Boolean(process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RENDER);
}

function authHeaders(server) {
  if (!server.authEnv) return {};
  const secret = process.env[server.authEnv];
  if (!secret) throw new Error(`MCP credential environment variable ${server.authEnv} is not set.`);
  if (/[\r\n]/.test(secret)) throw new Error("MCP credential contains invalid line breaks.");
  const value = server.authScheme ? `${server.authScheme} ${secret}` : secret;
  return { [server.authHeader || "Authorization"]: value };
}

async function requestJsonRpc(server, payload, { sessionId = null, protocolVersion = null } = {}) {
  const resolved = await validateEndpoint(server.url, { checkDns: true });
  const url = resolved.url;
  const addresses = resolved.addresses || [{ address: cleanHostname(url.hostname), family: net.isIP(cleanHostname(url.hostname)) }];
  const selected = addresses.find((entry) => isPublicIp(entry.address) || isLoopbackIp(entry.address)) || addresses[0];
  const headers = {
    ...authHeaders(server),
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  };
  if (sessionId) headers["MCP-Session-Id"] = sessionId;
  if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
  const host = cleanHostname(url.hostname);
  const transport = url.protocol === "https:" ? https : http;
  const body = JSON.stringify(payload);
  const response = await new Promise((resolve, reject) => {
    let settled = false;
    const req = transport.request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || (url.protocol === "https:" ? 443 : 80),
      path: `${url.pathname || "/"}${url.search}`,
      method: "POST",
      headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      timeout: server.timeoutMs || DEFAULT_TIMEOUT_MS,
      ...(url.protocol === "https:" && net.isIP(host) === 0 ? { servername: host } : {}),
      lookup: (_hostname, options, callback) => {
        if (typeof options === "function") { callback = options; options = {}; }
        if (options?.all) callback(null, addresses.map((entry) => ({ address: entry.address, family: entry.family })));
        else callback(null, selected.address, selected.family || net.isIP(selected.address));
      },
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) {
          res.destroy(new Error("MCP server response exceeded the 2 MB limit."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", (error) => { if (!settled) { settled = true; reject(error); } });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("timeout", () => req.destroy(new Error("MCP server request timed out.")));
    req.on("error", (error) => { if (!settled) { settled = true; reject(error); } });
    req.end(body);
  });

  if (response.status < 200 || response.status >= 300) {
    if (response.status === 404 && sessionId) throw Object.assign(new Error("MCP session expired; reconnect and retry."), { code: "MCP_SESSION_EXPIRED" });
    throw new Error(`MCP server returned HTTP ${response.status}.`);
  }
  const contentType = String(response.headers["content-type"] || "").toLowerCase();
  let message = null;
  if (response.body.trim()) {
    if (contentType.includes("application/json")) {
      try { message = JSON.parse(response.body); } catch { throw new Error("MCP server returned invalid JSON."); }
    } else if (contentType.includes("text/event-stream")) {
      message = parseSseResponse(response.body, payload.id);
    } else {
      throw new Error("MCP server returned an unsupported content type.");
    }
  }
  return { message, sessionId: response.headers["mcp-session-id"] || sessionId };
}

function parseSseResponse(body, expectedId) {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!data) continue;
    let message;
    try { message = JSON.parse(data); } catch { continue; }
    if (expectedId == null || String(message.id) === String(expectedId)) return message;
  }
  throw new Error("MCP event stream ended before it returned the matching response.");
}

function assertRpcResult(message, id, method) {
  if (!message || message.jsonrpc !== "2.0" || String(message.id) !== String(id)) throw new Error(`MCP ${method} response did not match its request.`);
  if (message.error) throw new Error(`MCP ${method} failed: ${String(message.error.message || "protocol error").slice(0, 300)}`);
  if (!message.result || typeof message.result !== "object") throw new Error(`MCP ${method} returned no result.`);
  return message.result;
}

async function connectServer(server) {
  const initializeId = randomUUID();
  const initialized = await requestJsonRpc(server, {
    jsonrpc: "2.0", id: initializeId, method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "SIA", version: "2.7.34" },
    },
  });
  const initResult = assertRpcResult(initialized.message, initializeId, "initialize");
  if (!PROTOCOL_VERSIONS.has(initResult.protocolVersion)) throw new Error("MCP server selected an unsupported protocol version.");
  const connection = { server, sessionId: initialized.sessionId, protocolVersion: initResult.protocolVersion };
  const notice = await requestJsonRpc(server, { jsonrpc: "2.0", method: "notifications/initialized" }, connection);
  return connection;
}

async function listRemoteTools(connection) {
  const tools = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const id = randomUUID();
    const params = cursor ? { cursor } : {};
    const response = await requestJsonRpc(connection.server, {
      jsonrpc: "2.0", id, method: "tools/list", params,
    }, connection);
    const result = assertRpcResult(response.message, id, "tools/list");
    if (!Array.isArray(result.tools)) throw new Error("MCP tools/list response did not include a tools array.");
    for (const tool of result.tools) {
      if (!tool || typeof tool.name !== "string" || tool.name.length < 1 || tool.name.length > 128) continue;
      const schema = tool.inputSchema;
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) continue;
      if (schema.type && schema.type !== "object") continue;
      if (Buffer.byteLength(JSON.stringify(schema), "utf8") > 64 * 1024) continue;
      tools.push({
        name: tool.name,
        description: typeof tool.description === "string" ? tool.description.slice(0, 2000) : "",
        inputSchema: schema,
      });
      if (tools.length >= MAX_TOOLS) break;
    }
    if (tools.length >= MAX_TOOLS || !result.nextCursor) break;
    cursor = String(result.nextCursor).slice(0, 1024);
  }
  return tools;
}

function makeExposedName(serverName, toolName) {
  const clean = (value) => value.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
  const suffix = createHash("sha256").update(`${serverName}\0${toolName}`).digest("hex").slice(0, 8);
  const prefix = `mcp_${clean(serverName).slice(0, 16)}_`;
  const toolPart = clean(toolName).slice(0, Math.max(1, 64 - prefix.length - suffix.length - 1));
  return `${prefix}${toolPart}_${suffix}`;
}

function getMcpConfig() {
  return readConfig();
}

function saveMcpConfig(config) {
  if (!config || !Array.isArray(config.servers) || config.servers.length > 8) throw new Error("MCP config must contain at most 8 servers.");
  const servers = config.servers.map(normalizeServer);
  const names = new Set();
  for (const server of servers) {
    if (names.has(server.name)) throw new Error(`Duplicate MCP server name: ${server.name}`);
    names.add(server.name);
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempPath = `${MCP_CONFIG_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify({ servers }, null, 2), { mode: 0o600 });
  fs.renameSync(tempPath, MCP_CONFIG_PATH);
  activeTools.clear();
  connections.clear();
  serverStatuses.clear();
  serverStatuses.clear();
  return { servers };
}

function publicServer(server) {
  let publicUrl = "";
  try {
    const parsed = new URL(String(server.url || ""));
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    publicUrl = parsed.toString();
  } catch { publicUrl = ""; }
  return {
    name: server.name,
    url: publicUrl,
    enabled: server.enabled === true,
    description: server.description || "",
    authConfigured: Boolean(server.authEnv && process.env[server.authEnv]),
    authEnv: server.authEnv || "",
    authHeader: server.authHeader || "Authorization",
    authScheme: server.authScheme || "Bearer",
    toolRisks: server.toolRisks || {},
    timeoutMs: server.timeoutMs || DEFAULT_TIMEOUT_MS,
  };
}

async function getActiveTools() {
  activeTools.clear();
  connections.clear();
  const config = readConfig();
  const resultByServer = await Promise.all(config.servers.filter((item) => item?.enabled === true).map(async (rawServer) => {
    let server;
    try { server = normalizeServer(rawServer); } catch (error) {
      logStructuredEvent("mcp.server", { action: "validate", status: "failed", code: "MCP_CONFIG_INVALID" });
      if (typeof rawServer?.name === "string") {
        serverStatuses.set(rawServer.name.slice(0, 64), {
          name: rawServer.name.slice(0, 64), status: "failed", code: "MCP_CONFIG_INVALID",
          message: String(error?.message || "Invalid MCP server configuration.").slice(0, 300),
        });
      }
      return [];
    }
    try {
      const connection = await connectServer(server);
      const tools = await listRemoteTools(connection);
      connections.set(server.name, connection);
      serverStatuses.set(server.name, { name: server.name, status: "connected", toolCount: tools.length });
      const discovered = [];
      for (const tool of tools) {
        const exposedName = makeExposedName(server.name, tool.name);
        const item = {
          server: server.name,
          remoteName: tool.name,
          name: exposedName,
          description: `[MCP: ${server.name}] ${tool.description || tool.name}`,
          params: tool.inputSchema,
          risk: server.toolRisks[tool.name] === "safe" ? "safe" : "risky",
        };
        activeTools.set(exposedName, { ...item, connection });
        discovered.push(item);
      }
      logStructuredEvent("mcp.server", { action: "discover", status: "connected" });
      return discovered;
    } catch (error) {
      serverStatuses.set(server.name, {
        name: server.name,
        status: "failed",
        code: safeErrorCode(error),
        message: String(error?.message || "MCP connection failed.").slice(0, 300),
      });
      logStructuredEvent("mcp.server", { action: "discover", status: "failed", code: safeErrorCode(error) });
      return [];
    }
  }));
  return resultByServer.flat();
}

function safeErrorCode(error) {
  const code = String(error?.code || "MCP_CONNECTION_FAILED").toUpperCase();
  return /^[A-Z0-9_.-]{1,64}$/.test(code) ? code : "MCP_CONNECTION_FAILED";
}

function getActiveTool(name) {
  return activeTools.get(name) || null;
}

function getServerStatuses() {
  return [...serverStatuses.values()];
}

async function executeTool(name, args = {}) {
  const tool = getActiveTool(name);
  if (!tool) throw new Error("This MCP tool is no longer available. Refresh the configured MCP server list and retry.");
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("MCP tool arguments must be a JSON object.");
  const id = randomUUID();
  let requestId = id;
  let response;
  try {
    response = await requestJsonRpc(tool.connection.server, {
      jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: tool.remoteName, arguments: args || {} },
    }, tool.connection);
  } catch (error) {
    if (error?.code !== "MCP_SESSION_EXPIRED" || !tool.connection.sessionId) throw error;
    const fresh = await connectServer(tool.connection.server);
    connections.set(tool.server, fresh);
    tool.connection = fresh;
    requestId = randomUUID();
    response = await requestJsonRpc(fresh.server, {
      jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: tool.remoteName, arguments: args || {} },
    }, fresh);
  }
  const result = assertRpcResult(response.message, requestId, "tools/call");
  if (result.isError === true) {
    const message = Array.isArray(result.content)
      ? result.content.filter((part) => part?.type === "text").map((part) => part.text).join("\n").slice(0, 4000)
      : "The MCP tool reported an execution error.";
    throw new Error(message || "The MCP tool reported an execution error.");
  }
  return { content: sanitizeToolContent(result.content), structuredContent: boundedStructuredContent(result.structuredContent) };
}

function sanitizeToolContent(content) {
  if (!Array.isArray(content)) return [];
  let remainingText = 20_000;
  return content.slice(0, 40).map((item) => {
    if (item?.type === "text") {
      const text = String(item.text || "").slice(0, remainingText);
      remainingText -= text.length;
      return { type: "text", text };
    }
    if (item?.type === "image" || item?.type === "audio") return { type: item.type, mimeType: String(item.mimeType || "application/octet-stream"), omitted: true };
    if (item?.type === "resource_link") return { type: "resource_link", name: String(item.name || "Resource").slice(0, 200), uri: String(item.uri || "").slice(0, 2000) };
    return { type: String(item?.type || "unknown") };
  });
}

function boundedStructuredContent(value) {
  if (value == null) return undefined;
  try {
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized, "utf8") <= 20_000) return value;
  } catch {}
  return undefined;
}

async function refreshActiveTools() {
  return getActiveTools();
}

module.exports = {
  getMcpConfig,
  saveMcpConfig,
  getActiveTools,
  getActiveTool,
  executeTool,
  refreshActiveTools,
  getServerStatuses,
  publicServer,
  makeExposedName,
  validateEndpoint,
  isPublicIp,
};
