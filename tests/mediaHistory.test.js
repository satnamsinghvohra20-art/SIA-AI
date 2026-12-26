const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

test("completed images reopen through authenticated history across chat, stream, Council and Device Control", { timeout: 60000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-media-history-"));
  const child = spawn(process.execPath, ["--require", path.join(__dirname, "helpers/mediaProvider.cjs"), "server/index.js", "--local-accounts"], {
    cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, NODE_ENV: "production", PORT: "0", HOST: "127.0.0.1",
      SIA_PASSWORD: "media-test-only", SESSION_SECRET: "media-test-secret",
      OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", RUNWAYML_API_SECRET: "",
      NEON_DATABASE_URL: "", DATABASE_URL: "", SIA_DATA_DIR: directory,
      RAILWAY_VOLUME_MOUNT_PATH: directory, RAILWAY_SERVICE_ID: "media-test",
      SIA_FREE_ONLY: "true", SIA_MEDIA_PROVIDER: "free",
    },
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const ended = new Promise(resolve => child.once("exit", resolve));
      child.kill();
      await ended;
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-20000); });
  let base;
  for (let i = 0; i < 300 && !base; i++) {
    assert.equal(child.exitCode, null, output);
    const entry = output.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } })
      .find(item => item.event === "server.lifecycle" && item.action === "startup");
    if (entry?.port) base = "http://127.0.0.1:" + entry.port;
    else await delay(100);
  }
  assert.ok(base, output);
  let cookie = "";
  const request = async (route, body) => {
    const result = await fetch(base + route, {
      method: body ? "POST" : "GET", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(result.status, route === "/api/conversations" ? 201 : 200, route);
    return result;
  };
  const login = await request("/api/login", { password: "media-test-only" });
  cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const ids = new Set();
  const results = [];
  for (const route of ["/api/chat", "/api/chat/stream", "/api/chat/consensus", "/api/device/command"]) {
    const { conversation } = await (await request("/api/conversations", {})).json();
    const conversationId = conversation.id;
    const message = "Generate an image of a teapot";
    const response = await request(route, route.includes("device")
      ? { conversationId, instruction: message, background: true } : { conversationId, message });
    const intent = route.endsWith("/stream")
      ? JSON.parse((await response.text()).match(/event: media_intent\ndata: ([^\n]+)/)[1])
      : (await response.json()).mediaIntent;
    assert.equal(intent?.ready, true, route);
    assert.ok(!ids.has(intent.taskId));
    ids.add(intent.taskId);
    const readHistory = async () => (await (await request("/api/history?conversationId=" + conversationId)).json()).messages;
    const history = await readHistory();
    assert.equal(history.length, 2);
    assert.equal(history[0].mediaTaskId, undefined);
    assert.equal(history[1].mediaTaskId, intent.taskId, route);
    assert.deepEqual(await readHistory(), history);
    assert.doesNotMatch(JSON.stringify(history), /pollinations\.ai|data:image|iVBORw0KGgo/);
    const download = "/api/media/tasks/" + intent.taskId + "/download";
    assert.equal((await fetch(base + download)).status, 401);
    const image = await request(download);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.ok((await image.arrayBuffer()).byteLength > 32);
    results.push({ conversationId, download });
  }
  const removed = await fetch(base + "/api/conversations/" + results[0].conversationId, {
    method: "DELETE", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }),
  });
  assert.equal(removed.status, 200);
  assert.equal((await fetch(base + results[0].download, { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await request(results[1].download)).status, 200);
  const { conversation } = await (await request("/api/conversations", {})).json();
  const failed = await (await request("/api/chat", { conversationId: conversation.id, message: "Generate image of INVALID" })).json();
  assert.equal(failed.mediaIntent.generated, false);
  const history = await (await request("/api/history?conversationId=" + conversation.id)).json();
  assert.equal(history.messages.length, 2);
  assert.equal(history.messages[1].mediaTaskId, undefined);
});
