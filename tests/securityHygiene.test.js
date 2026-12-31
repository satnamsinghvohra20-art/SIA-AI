const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync, spawnSync } = require("node:child_process");

test("tracked files contain no common live provider tokens", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const tokenPatterns = [
    new RegExp(["sk", "or", "v1"].join("-") + "-[A-Za-z0-9_-]{32,}"),
    new RegExp("sk" + "_[A-Za-z0-9_-]{24,}"),
    new RegExp("Android" + "Pair" + "_[A-Za-z0-9_-]{12,}"),
    new RegExp("AI" + "za[0-9A-Za-z_-]{30,}"),
    new RegExp("gh" + "[pousr]_[A-Za-z0-9]{20,}"),
    new RegExp("github" + "_pat_[A-Za-z0-9_]{20,}"),
  ];

  for (const file of tracked) {
    assert.doesNotMatch(file, /(?:^|\/)sia-memory-backup-.*\.json$|\.dpapi$/i);
    const stat = fs.statSync(file);
    if (stat.size > 5 * 1024 * 1024) continue;
    const content = fs.readFileSync(file, "utf8");
    assert.equal(tokenPatterns.some((pattern) => pattern.test(content)), false,
      `A tracked file contains a credential-like token: ${file}`);
  }
});

test("local secrets and per-session memory stay ignored while the sample env remains tracked", () => {
  const paths = [
    ".env", ".env.production", "data/sessions/example/brain-state.json",
    "sia-memory-backup-2026-08-01.json", "data/sia-memory-backup-2026-08-01 (1).json",
    "data/private.dpapi", "SIA-Backups/recovery.json", "backups/session.json",
  ];
  const ignored = spawnSync("git", ["check-ignore", "--no-index", ...paths], {
    encoding: "utf8",
  });
  assert.equal(ignored.status, 0, "secret and session-memory paths should be ignored by Git");
  assert.equal(ignored.stdout.trim().split(/\r?\n/).length, paths.length);

  const sample = spawnSync("git", ["check-ignore", "--no-index", ".env.example"], { encoding: "utf8" });
  assert.notEqual(sample.status, 0, ".env.example must remain available as a safe template");
});

test("build context excludes environment files, private snapshots and local state", () => {
  const dockerfile = fs.readFileSync("Dockerfile", "utf8");
  assert.match(dockerfile, /^RUN npm ci [^\r\n]*--ignore-scripts\s*$/m);
  assert.doesNotMatch(dockerfile, /\|\|\s*npm install/);
  const rules = new Set(fs.readFileSync(".dockerignore", "utf8").split(/\r?\n/));
  for (const rule of [".env", ".env.*", "**/.env", "**/.env.*", "*.dpapi", "**/*.dpapi",
    "sia-memory-backup-*.json", "**/sia-memory-backup-*.json", "data/accounts/", "data/sessions/",
    "data/knowledge.json", "data/live-status.json", "data/device/paired/"]) {
    assert.ok(rules.has(rule), "Missing exclusion for " + rule);
  }
});
