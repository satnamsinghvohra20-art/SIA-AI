const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { createDictationWorker, findSpeechRuntime } = require("../desktop-companion/windowsDictation");
const { MAX_DICTATION_BYTES } = require("../server/deviceControl/companionProtocol");

function setup(t, options = {}) {
  const children = [];
  const api = createDictationWorker({
    platform: "win32",
    findRuntime: () => null,
    spawnImpl(program, args, config) {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), kills: 0,
        kill() { this.kills++; }, program, args, config,
        reply(sequence, text, review = false) {
          this.stdout.write(JSON.stringify({ sequence, text, confidence: 0.87, review }) + "\r\n");
        },
      });
      children.push(child);
      return child;
    },
    ...options,
  });
  t.after(api.closeDictation);
  return { children, ...api };
}

test("Windows dictation starts silently, sends only length-prefixed samples and isolates successive turns", async t => {
  const { children, transcribePcm, warmDictation, closeDictation } = setup(t);
  warmDictation();
  warmDictation();
  const [child] = children;
  assert.equal(child.program, "powershell.exe");
  assert.equal(child.config.windowsHide, true);
  assert.doesNotMatch(child.args.join(" "), /SetInputToDefaultAudioDevice|Invoke-Expression/i);
  const first = transcribePcm("AAECAw==");
  await assert.rejects(transcribePcm("BAU="), /busy/);
  child.stdout.write("rea");
  assert.equal(child.stdin.read(), null);
  child.stdout.write("dy\r\n");
  assert.deepEqual(child.stdin.read(), Buffer.from([4,0,0,0,0,1,2,3]));
  child.stdout.write('{"sequence":1,"text":" first ","confidence":0.');
  child.stdout.write('9,"review":false}\r\n');
  assert.deepEqual(await first, { text: "first", confidence: 0.9, review: false });
  const second = transcribePcm("BAU=");
  assert.deepEqual(child.stdin.read(), Buffer.from([2,0,0,0,4,5]));
  child.reply(2, "second", true);
  assert.deepEqual(await second, { text: "second", confidence: 0.87, review: true });
  assert.equal(children.length, 1);
  closeDictation();
  closeDictation();
  assert.equal(child.kills, 1);
});

test("speech runtime selection requires a local PowerShell installation with System.Speech", () => {
  const program = "C:/Program Files/PowerShell/7/pwsh.exe";
  const env = { ProgramFiles: "C:/Program Files", LOCALAPPDATA: "C:/Local" };
  const files = new Map();
  let configured;
  const io = {
    realpathSync: { native: file => {
      const key = file.replaceAll("\\", "/");
      if (!files.has(key)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return files.get(key);
    } },
    readFileSync() {
      if (configured) return configured;
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  };
  const add = name => files.set(name, name);
  add(env.ProgramFiles);
  add(program);
  assert.equal(findSpeechRuntime(env, io), null);
  add("C:/Program Files/PowerShell/7/System.Speech.dll");
  assert.equal(findSpeechRuntime(env, io), program);
  files.delete(program);
  configured = "C:/Program Files/Speech/pwsh.exe";
  add(configured);
  add("C:/Program Files/Speech/System.Speech.dll");
  assert.equal(findSpeechRuntime(env, io), configured);
  files.set(configured, "C:/Downloads/pwsh.exe");
  assert.equal(findSpeechRuntime(env, io), null);
  for (configured of ["pwsh.exe", "C:/Downloads/pwsh.exe", "C:/Program Files/Speech/other.exe", "//example.test/share/pwsh.exe"]) {
    add(configured);
    assert.equal(findSpeechRuntime(env, io), null);
  }
});

test("preferred speech worker falls back only before readiness, without sending or replaying audio", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  for (const reason of ["timeout", "error", "missing-language"]) {
    const pc = setup(t, { findRuntime: () => "preferred" });
    const pending = pc.prepareDictation();
    const first = pc.children[0];
    assert.equal(first.program, "preferred");
    if (reason === "timeout") t.mock.timers.tick(10_000);
    if (reason === "error") first.emit("error", new Error("unavailable"));
    if (reason === "missing-language") first.emit("close", 3);
    first.stdout.write("ready\n");
    first.emit("close", 1);
    assert.equal(pc.children.length, 2);
    const second = pc.children[1];
    assert.equal(second.program, "powershell.exe");
    assert.equal(first.stdin.read(), null);
    second.stdout.write("ready\n");
    assert.deepEqual(await pending, { ready: true });
    const transcript = pc.transcribePcm("AAE=");
    assert.deepEqual(second.stdin.read(), Buffer.from([2, 0, 0, 0, 0, 1]));
    second.reply(1, "one command");
    assert.equal((await transcript).text, "one command");
    pc.closeDictation();
  }
});

test("an immediate launch failure switches once without losing or duplicating a queued voice turn", async t => {
  t.mock.method(console, "warn", () => {});
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
  });
  const programs = [];
  const pc = setup(t, {
    findRuntime: () => "preferred",
    spawnImpl(program) {
      programs.push(program);
      if (program === "preferred") throw new Error("missing");
      return child;
    },
  });
  const pending = pc.transcribePcm("AAE=");
  assert.equal(child.stdin.read(), null);
  child.stdout.write("ready\n");
  assert.deepEqual(child.stdin.read(), Buffer.from([2, 0, 0, 0, 0, 1]));
  child.stdout.write(JSON.stringify({ sequence: 1, text: "one", confidence: 0.95, review: false }) + "\n");
  assert.equal((await pending).text, "one");
  assert.deepEqual(programs, ["preferred", "powershell.exe"]);
});

test("a failed fallback launch releases pending voice checks and permits a clean retry", async t => {
  t.mock.method(console, "warn", () => {});
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
  });
  const launches = [];
  const pc = setup(t, {
    findRuntime: () => "preferred",
    spawnImpl(program) {
      launches.push(program);
      if (program !== "preferred") throw new Error("no shell");
      return child;
    },
  });
  const pending = pc.prepareDictation();
  child.emit("error", new Error("missing"));
  await assert.rejects(pending, /did not start/);
  assert.equal(await pc.waitForWarm(), false);
  const next = pc.prepareDictation();
  child.stdout.write("ready\n");
  assert.deepEqual(await next, { ready: true });
  assert.deepEqual(launches, ["preferred", "powershell.exe", "preferred"]);
});

test("a cold start timeout on both speech engines retries the preferred engine on the next request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const pc = setup(t, { findRuntime: () => "preferred" });
  const pending = pc.prepareDictation();
  t.mock.timers.tick(10_000);
  assert.deepEqual(pc.children.map(child => child.program), ["preferred", "powershell.exe"]);
  t.mock.timers.tick(80_000);
  await assert.rejects(pending, /did not start/);
  assert.equal(await pc.waitForWarm(), false);
  assert.equal(pc.children.length, 2, "never automatically restart a timed-out request");
  const next = pc.prepareDictation();
  const retry = pc.children[2];
  pc.children[0].stdout.write("ready\n");
  pc.children[1].stdout.write("ready\n");
  retry.stdout.write("ready\n");
  assert.deepEqual(await next, { ready: true });
  assert.equal(retry.program, "preferred");
  for (const child of pc.children) assert.equal(child.stdin.read(), null, "preparing must never send audio");
});

test("a working fallback stays selected on the next speech startup", async t => {
  t.mock.method(console, "warn", () => {});
  const pc = setup(t, { findRuntime: () => "preferred" });
  const pending = pc.prepareDictation();
  pc.children[0].emit("close", 1);
  pc.children[1].stdout.write("ready\n");
  assert.deepEqual(await pending, { ready: true });
  pc.closeDictation();
  const next = pc.prepareDictation();
  pc.children[2].stdout.write("ready\n");
  assert.deepEqual(await next, { ready: true });
  assert.equal(pc.children[2].program, "powershell.exe");
});

test("a preferred worker cannot replay a recording on a later failure or revive after shutdown", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pc = setup(t, { findRuntime: () => "preferred" });
  const transcript = pc.transcribePcm("BAU=");
  const first = pc.children[0];
  assert.equal(first.program, "preferred");
  first.stdout.write("ready\n");
  t.mock.timers.tick(11_000);
  assert.equal(first.stdin.read().length, 6);
  first.emit("close", 1);
  await assert.rejects(transcript, /could not transcribe/);
  assert.equal(pc.children.length, 1);
  pc.warmDictation();
  pc.closeDictation();
  pc.children[1].emit("close", 1);
  t.mock.timers.tick(20_000);
  assert.equal(pc.children.length, 2);
});

test("Windows language packs without command rules can still use ordinary dictation", async t => {
  const pc = setup(t);
  const warning = t.mock.method(console, "warn", () => {});
  const prepared = pc.prepareDictation();
  const [child] = pc.children;
  child.stdout.write("ready-basic\r\n");
  assert.deepEqual(await prepared, { ready: true });
  assert.equal(warning.mock.callCount(), 1);
  const transcript = pc.transcribePcm("AAE=");
  child.reply(1, "ordinary speech");
  assert.equal((await transcript).text, "ordinary speech");
});

test("companion prewarming can be confirmed before the user records speech", async t => {
  const { children, warmDictation, waitForWarm, transcribePcm } = setup(t);
  warmDictation();
  const ready = waitForWarm();
  assert.equal(children.length, 1);
  children[0].stdout.write("ready\n");
  assert.equal(await ready, true);
  const request = transcribePcm("AAE=");
  children[0].reply(1, "ready before recording");
  assert.equal((await request).text, "ready before recording");
});

test("a short disconnect reuses only an idle recognizer and a long outage releases it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pc = setup(t);
  pc.warmDictation();
  const [child] = pc.children;
  child.stdout.write("ready\n");
  pc.disconnectDictation();
  t.mock.timers.tick(10_000);
  assert.deepEqual(await pc.prepareDictation(), { ready: true });
  t.mock.timers.tick(30_000);
  assert.equal(pc.children.length, 1);
  assert.equal(child.kills, 0);
  assert.equal(child.stdin.read(), null);
  pc.disconnectDictation();
  t.mock.timers.tick(20_000);
  pc.disconnectDictation(); // A failed retry must not extend the deadline.
  t.mock.timers.tick(10_000);
  assert.equal(child.kills, 1);
  pc.warmDictation();
  assert.equal(pc.children.length, 2);
});

test("disconnect cancels any readiness check or recording and ignores late results", async t => {
  const pc = setup(t);
  const preparing = pc.prepareDictation();
  pc.disconnectDictation();
  await assert.rejects(preparing, /did not start/);
  const queued = pc.transcribePcm("AAE=");
  pc.disconnectDictation();
  await assert.rejects(queued, /could not transcribe/);
  pc.children[1].stdout.write("ready\n");
  assert.equal(pc.children[1].stdin.read(), null);
  const recording = pc.transcribePcm("AgM=");
  pc.children[2].stdout.write("ready\n");
  pc.disconnectDictation();
  await assert.rejects(recording, /could not transcribe/);
  assert.deepEqual(pc.children.map(child => child.kills), [1, 1, 1]);
  const next = pc.transcribePcm("BAU=");
  pc.children[2].reply(1, "previous socket");
  pc.children[3].stdout.write("ready\n");
  pc.children[3].reply(1, "new socket");
  assert.equal((await next).text, "new socket");
});

test("slow Windows preparation never spends the recording deadline or sends audio", async t => {
  const pc = setup(t, { timeoutMs: 10 });
  const ready = pc.prepareDictation();
  const [child] = pc.children;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(child.stdin.read(), null);
  child.stdout.write("ready\n");
  assert.deepEqual(await ready, { ready: true });
  const pending = pc.transcribePcm("AAE=");
  await assert.rejects(pc.prepareDictation(), /busy/);
  child.reply(1, "new words");
  assert.equal((await pending).text, "new words");
});

test("preparation distinguishes a missing recognizer and a disconnected PC", async t => {
  const pc = setup(t);
  const missing = pc.prepareDictation();
  pc.children[0].emit("close", 3);
  assert.deepEqual(await missing, { unavailable: true });
  const stopped = pc.prepareDictation();
  pc.closeDictation();
  await assert.rejects(stopped, /did not start/);
  const other = setup(t, { platform: "linux" });
  assert.deepEqual(await other.prepareDictation(), { unavailable: true });
  assert.equal(other.children.length, 0);
});

test("dictation rejects malformed recordings and unsupported PCs before launch", async t => {
  const pc = setup(t);
  for (const audio of ["", null, "AQ==", "AAE==", "A".repeat(Math.ceil(MAX_DICTATION_BYTES / 3) * 4 + 4)]) {
    await assert.rejects(pc.transcribePcm(audio), /Invalid PC audio/);
  }
  assert.equal(pc.children.length, 0);
  const other = setup(t, { platform: "linux" });
  other.warmDictation();
  await assert.rejects(other.transcribePcm("AAE="), /Windows PC/);
  assert.equal(other.children.length, 0);
});

test("a missing Windows language pack is reported without writing samples", async t => {
  const { children, transcribePcm } = setup(t);
  const pending = transcribePcm("AAE=");
  children[0].emit("close", 3);
  assert.deepEqual(await pending, { unavailable: true });
  assert.equal(children[0].stdin.read(), null);
});

test("a stale or invalid response cannot start a task or get replayed", async t => {
  const { children, transcribePcm } = setup(t);
  const initial = transcribePcm("AAE=");
  const [child] = children;
  child.stdout.write("ready\n");
  child.reply(1, "turn one");
  await initial;
  const pending = transcribePcm("BAU=");
  child.reply(1, "turn one");
  await assert.rejects(pending, /could not transcribe/);
  assert.equal(child.kills, 1);
  for (const bad of ["{}\n", "x".repeat(65537), "no\n", "1\n2\n"]) {
    const next = transcribePcm("Bgc=");
    const active = children.at(-1);
    active.stdout.write("ready\n");
    active.stdout.write(bad);
    await assert.rejects(next, /could not transcribe/);
    assert.equal(active.kills, 1);
  }
});

test("a slow Windows startup can finish after a request expires without replaying old audio", async t => {
  const { children, transcribePcm, warmDictation } = setup(t, { timeoutMs: 30, startupTimeoutMs: 5000 });
  warmDictation();
  const [child] = children;
  const expired = transcribePcm("AAE=");
  await assert.rejects(expired, /still starting/);
  assert.equal(child.kills, 0);
  child.stdout.write("ready\n");
  assert.equal(child.stdin.read(), null, "never write the expired samples");
  const fresh = transcribePcm("BAU=");
  assert.equal(children.length, 1);
  assert.deepEqual(child.stdin.read(), Buffer.from([2,0,0,0,4,5]));
  child.reply(1, "new recording only");
  assert.equal((await fresh).text, "new recording only");
});

test("dictation recovers after a timeout and ignores the previous worker's late answer", async t => {
  const { children, transcribePcm, closeDictation } = setup(t, { timeoutMs: 30 });
  const expired = transcribePcm("AAE=");
  children[0].stdout.write("ready\n");
  await assert.rejects(expired, /could not transcribe/);
  assert.equal(children[0].kills, 1);
  const next = transcribePcm("BAU=");
  children[0].reply(1, "expired");
  children[0].emit("close", 1);
  children[1].stdout.write("ready\n");
  children[1].reply(1, "current");
  assert.equal((await next).text, "current");
  const interrupted = transcribePcm("AAE=");
  closeDictation();
  await assert.rejects(interrupted, /could not transcribe/);
});
