"use strict";

// Signed-out release check for the private Railway deployment. Never load the
// owner's environment file, send a cookie or follow a redirect to a login.
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");

async function checkRelease(url) {
  const root = path.resolve(__dirname, "..");
  const base = URL.parse(url);
  if (!base || base.protocol !== "https:" || base.href !== base.origin + "/") {
    throw new Error("Provide the HTTPS origin of your SIA Railway deployment.");
  }
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const read = file => readFileSync(path.join(root, "client", file), "utf8").replaceAll("\r\n", "\n");
  const client = read("index.html");
  const assets = [...client.matchAll(/<script src="(app|voiceActivity|workflows)\.js\?v=([\d.]+)"/g)];
  const version = assets.find(match => match[1] === "app")?.[2];
  if (!version || !assets.some(match => match[1] === "voiceActivity") || !assets.some(match => match[1] === "workflows")) {
    throw new Error("Could not identify the local chat, voice and workflow scripts.");
  }
  const checks = [];
  function check(route, expected, inspect, method = "GET") {
    checks.push((async () => {
      const response = await fetch(new URL(route, base), {
        method, redirect: "manual", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20_000),
      });
      try {
        if (response.status !== expected) throw new Error("HTTP " + response.status + ", expected " + expected);
        if (inspect) await inspect(response);
      } finally {
        if (!response.bodyUsed) await response.body?.cancel();
      }
      return route;
    })().catch(error => {
      // No response bodies or personal data in test output.
      throw new Error(route + " — " + (error instanceof SyntaxError ? "invalid JSON" : error.message));
    }));
  }
  check("/api/health", 200, async response => {
    const health = await response.json();
    if (health.status !== "healthy" || health.memoryDatabase !== "connected" || health.persistence !== "configured") {
      throw new Error("Server or persistent memory is not ready");
    }
    if (health.revision !== revision) throw new Error("Expected Git revision " + revision);
    if (response.headers.get("X-SIA-Client-Version") !== version) throw new Error("Stale client version");
  });
  for (const [, name, v] of assets) {
    check("/" + name + ".js?v=" + v, 200, async response => {
      if ((await response.text()).replaceAll("\r\n", "\n") !== read(name + ".js")) {
        throw new Error("Deployed script differs from this checkout");
      }
    });
  }
  check("/", 200, async response => {
    const html = (await response.text()).replaceAll("\r\n", "\n");
    if (html !== read("owner-login.html")) throw new Error("Expected the private Google sign-in page");
  });
  for (const name of ["owner-login", "accounts"]) {
    const file = name === "owner-login" ? "owner-login.html" : "member.html";
    const version = read(file).match(new RegExp(name + "\\.js\\?v=([\\d.]+)"))?.[1];
    if (!version) throw new Error("Missing sign-in script version");
    check("/" + name + ".js?v=" + version, 200, async response => {
      if ((await response.text()).replaceAll("\r\n", "\n") !== read(name + ".js")) throw new Error("Unexpected sign-in script");
    });
  }
  check("/api/accounts/chats", 401);
  check("/api/accounts/admin", 401);
  for (const oldLink of ["/member.html", "/accounts.html"]) {
    check(oldLink, 302, response => {
      if (response.headers.get("location") !== "/") throw new Error("Expected redirect to home");
    });
  }
  check("/api/accounts/current", 200, async response => {
    if ((await response.json()).role !== "visitor") throw new Error("Expected signed-out role");
  });
  check("/api/conversations", 401);
  check("/api/memory/export", 401);
  check("/api/history", 401);
  check("/api/browser-companion/status", 401);
  check("/api/browser-companion/pair", 401, null, "POST");
  check("/api/desktop-companion/status", 401);
  check("/api/voice/prepare-pc", 401, null, "POST");
  check("/api/voice/transcribe/pc", 401, null, "POST");
  const failures = (await Promise.allSettled(checks)).filter(item => item.status === "rejected");
  if (failures.length) throw new Error(failures.map(item => item.reason.message).join("\n"));
  console.log("Passed", checks.length, "signed-out deployment checks for", revision, "client", version);
}

checkRelease(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
