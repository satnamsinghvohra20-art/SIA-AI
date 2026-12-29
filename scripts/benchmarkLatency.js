"use strict";

// Run with node scripts/benchmarkLatency.js. A private loopback server and a
// simulated PC exercise the real HTTP, history, routing and WebSocket paths.
// Timing varies with the host. Assert correct replies and dispatch counts,
// never an arbitrary wall-clock threshold.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: sleep } = require("node:timers/promises");
const WebSocket = require("ws");

const samples = 7;
const simulatedActionMs = 455;
const saved = process.argv.includes("--saved");
const median = values => Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]);

async function serverAddress(child) {
  const lines = createInterface({ input: child.stdout });
  const timer = setTimeout(() => lines.close(), 45000);
  try {
    for await (const line of lines) {
      if (!line.startsWith("{")) continue;
      const event = JSON.parse(line);
      if (event.event === "server.lifecycle" && event.action === "startup" && event.port) {
        return "http://127.0.0.1:" + event.port;
      }
    }
    throw new Error("The isolated SIA server did not start.");
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdout.resume();
  }
}

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-latency-"));
  const password = randomUUID();
  let child, pc;
  try {
    const preload = saved ? ["--require", require.resolve("../tests/helpers/offlineMemory.cjs")] : [];
    child = spawn(process.execPath, [...preload, "server/index.js", "--local-accounts"], {
      cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      env: {
        ...process.env, NODE_ENV: "production", PORT: "0", HOST: "127.0.0.1",
        SIA_DATA_DIR: dir, RAILWAY_VOLUME_MOUNT_PATH: dir, RAILWAY_SERVICE_ID: "latency-test",
        SIA_PASSWORD: password, SESSION_SECRET: randomUUID(), SIA_FREE_ONLY: "true",
        SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART: "1", DATABASE_URL: "",
        NEON_DATABASE_URL: saved ? "postgres://test.invalid/isolated-memory" : "",
        SIA_LATENCY_FIXTURE: saved ? "1" : "",
        OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", RUNWAYML_API_SECRET: "", ANDROID_PAIR_TOKEN: "",
      },
    });
    const base = await serverAddress(child);
    const headers = { "Content-Type": "application/json" };
    async function request(route, body, wait = false) {
      const response = await fetch(base + "/api/" + route, {
        method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: wait ? { ...headers, "X-SIA-Wait-For-Update": "1" } : headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.status, route === "conversations" ? 201 : 200, route + " returned " + response.status);
      return response;
    }
    const login = await request("login", { password });
    headers.Cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const pair = await (await request("desktop-companion/pair", {})).json();
    const url = new URL("/ws/desktop", base.replace(/^http/, "ws"));
    url.search = new URLSearchParams({
      sessionId: pair.sessionId, pairToken: pair.pairToken, ownerId: pair.command.split(" ").at(-1),
    });
    pc = new WebSocket(url);
    let actions = 0;
    let submittedAt;
    const dispatchMs = [];
    pc.on("message", raw => {
      const { id, action } = JSON.parse(raw);
      if (!action) return;
      assert.equal(action, "get_system_info");
      dispatchMs.push(performance.now() - submittedAt);
      actions++;
      const result = { platform: "fixture-pc", architecture: "test", freeMemMB: 128, totalMemMB: 512, cpuCount: 2, uptimeSeconds: 400 };
      setTimeout(() => pc.send(JSON.stringify({ id, ok: true, result })), simulatedActionMs);
    });
    const [frame] = await once(pc, "message", { signal: AbortSignal.timeout(15000) });
    assert.equal(JSON.parse(frame).type, "desktop_companion_credential");

    // Stay inside the recent-message window. Background summarization and
    // any configured local inference service are outside this benchmark.
    const chats = [];
    for (let i = 0; i < 2; i++) {
      const { conversation } = await (await request("conversations", {})).json();
      chats.push({ id: conversation.id, messages: 0 });
    }
    const deviceChat = saved ? (await (await request("conversations", {})).json()).conversation : null;
    const times = { previousPoll: [], waitingPoll: [], calculation: [], recall: [] };
    const reads = { previousPoll: 0, waitingPoll: 0 };
    for (let i = 0; i < samples; i++) {
      // Alternate the order so one mode does not always get a warmed server.
      for (const wait of saved ? [true] : i % 2 ? [true, false] : [false, true]) {
        const key = wait ? "waitingPoll" : "previousPoll";
        const before = actions;
        const start = performance.now();
        submittedAt = start;
        let result = await (await request("device/command", {
          instruction: "Show system info", background: true, waitForResult: true, conversationId: deviceChat?.id,
        })).json();
        const id = result.taskId;
        let pause = false;
        for (let j = 0; j < 6 && result.status === "running"; j++) {
          if (pause) await sleep(650);
          const response = await request("device/task/" + id, undefined, wait);
          pause = response.headers.get("X-SIA-Waited") !== "1";
          reads[key]++;
          result = await response.json();
        }
        times[key].push(performance.now() - start);
        assert.equal(result.taskId, id);
        assert.equal(result.status, "done");
        assert.match(result.finalAnswer, /fixture-pc/);
        assert.equal(actions - before, 1);
      }
      const chat = chats[i % chats.length];
      for (const [key, message] of [
        ["calculation", "Calculate " + (217 + i) + " minus 83"],
        ["recall", "What was the result of the subtraction in my previous request?"],
      ]) {
        const start = performance.now();
        const reply = await (await request("chat", { message, conversationId: chat.id })).json();
        times[key].push(performance.now() - start);
        assert.equal(reply.answer, String(134 + i));
        assert.equal(reply.routing.classifiedBy, "instant_answer");
        chat.messages += 2;
      }
    }
    assert.equal(actions, samples * (saved ? 1 : 2));
    if (deviceChat) {
      const history = await (await request("history?conversationId=" + deviceChat.id)).json();
      assert.equal(history.messages.length, actions * 2);
      for (let i = 0; i < actions; i++) {
        assert.equal(history.messages[2 * i].content, "Show system info");
        assert.match(history.messages[2 * i + 1].content, /fixture-pc/);
      }
      const writes = await fs.readFile(path.join(dir, "fixture-writes"), "utf8");
      assert.doesNotMatch(writes, /K/, "direct commands should not queue AI profile extraction");
      console.log("Simulated database writes:", writes.length, "with 75 ms per database call, zero profile extraction calls.");
      delete times.previousPoll;
    }
    for (const chat of chats) {
      const history = await (await request("history?conversationId=" + encodeURIComponent(chat.id))).json();
      assert.equal(history.messages.length, chat.messages);
    }
    console.log({ samplesPerPath: samples, simulatedActionMs, actions, reads,
      medianInputToPcMs: median(dispatchMs),
      medianMs: Object.fromEntries(Object.entries(times).map(([key, values]) => [key, median(values)])) });
  } finally {
    pc?.terminate();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
