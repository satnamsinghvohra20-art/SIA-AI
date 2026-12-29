const { spawn } = require("node:child_process");
const { MAX_DICTATION_BYTES } = require("../server/deviceControl/companionProtocol");

// Audio goes only to stdin as raw mono samples. Never open the PC microphone,
// interpret a media container, write audio to disk or put user data in a script.
const DICTATION_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
$english = $installed | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq 'en' } | Select-Object -First 1
if (-not $english) { exit 3 }

# Add a small set of compound commands alongside unrestricted dictation.
# Only the search terms are dictated inside a rule. No transcripts or
# incoming app data are substituted into the grammar.
function Add-SiaSpeechRules($engine) {
  try {
    $status = [System.Speech.Recognition.Choices]::new([string[]]@(
      'show system information','show system info','list running apps',
      'show open windows','what programs are currently running','what apps are running'
    ))
    $join = [System.Speech.Recognition.Choices]::new([string[]]@('then','and then','and'))
    $sites = [System.Speech.Recognition.Choices]::new([string[]]@(
      'Wikipedia','Google','YouTube','DuckDuckGo','Google Maps','Google News',
      'Open Library','GitHub','Amazon','Flipkart'
    ))
    $navigate = [System.Speech.Recognition.Choices]::new([string[]]@('scroll down','scroll up'))
    foreach ($kind in 'status','navigate','search') {
      $rule = [System.Speech.Recognition.GrammarBuilder]::new()
      $rule.Culture = $english.Culture
      if ($kind -eq 'status') {
        $rule.Append($status)
        $rule.Append($join)
        $rule.Append($status)
      } else {
        $rule.Append('open')
        $rule.Append($sites)
        $rule.Append($join)
        if ($kind -eq 'navigate') { $rule.Append($navigate) }
        else { $rule.Append('search for'); $rule.AppendDictation() }
      }
      $g = [System.Speech.Recognition.Grammar]::new($rule)
      $g.Name = 'sia_' + $kind
      $engine.LoadGrammar($g)
    }
  } catch {
    # Some installed language packs support only ordinary dictation.
    $script:basicOnly = $true
  }
}

# Each recording has a fresh engine and stream. Clear its events before the next one.
function Read-SiaRecording($engine, [byte[]]$samples, [int]$sequence) {
  $stream = [IO.MemoryStream]::new($samples, $false)
  try {
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 16, 1)
    $engine.SetInputToAudioStream($stream, $format)
    $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(1200)
    $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1500)
    $parts = [Collections.Generic.List[string]]::new()
    $confidence = 1.0
    $review = $false
    $null = Register-ObjectEvent $engine SpeechRecognized -SourceIdentifier 'phrase'
    $null = Register-ObjectEvent $engine SpeechRecognitionRejected -SourceIdentifier 'unclear'
    $null = Register-ObjectEvent $engine RecognizeCompleted -SourceIdentifier 'complete'
    $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(20)
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    while ($true) {
      $item = Wait-Event -Timeout 15
      if (-not $item) { exit 4 }
      Remove-Event -EventIdentifier $item.EventIdentifier
      if ($item.SourceIdentifier -eq 'complete') {
        if ($item.SourceEventArgs.Error -or $item.SourceEventArgs.Cancelled) { exit 4 }
        break
      }
      if ($item.SourceIdentifier -eq 'unclear') { $review = $true; continue }
      $phrase = $item.SourceEventArgs.Result
      if (-not $phrase.Text -or $parts.Count -ge 64) { exit 4 }
      # A strong overall score can hide a very weak match on a site name.
      if ($phrase.Grammar.Name -like 'sia_*') {
        if ($phrase.Confidence -lt 0.70) { $review = $true }
        foreach ($word in $phrase.Words) {
          if ($word.Confidence -lt 0.10) { $review = $true; break }
          if ($word.Text -eq 'search') { break }
        }
      }
      $parts.Add($phrase.Text.Trim())
      $confidence = [Math]::Min($confidence, [double]$phrase.Confidence)
    }
    [PSCustomObject]@{ sequence = $sequence; text = $parts -join ' '; confidence = $confidence; review = $review } | ConvertTo-Json -Compress
  } finally {
    foreach ($name in 'phrase', 'unclear', 'complete') {
      Unregister-Event -SourceIdentifier $name -ErrorAction SilentlyContinue
      Remove-Event -SourceIdentifier $name -ErrorAction SilentlyContinue
    }
    $stream.Dispose()
  }
}
$reader = [IO.BinaryReader]::new([Console]::OpenStandardInput())
$sequence = 0
while ($true) {
  $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($english)
  $samples = $null
  try {
    # Load the grammar while idle, before announcing readiness or reading audio.
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    if (-not $basicOnly) { Add-SiaSpeechRules $engine }
    if ($sequence -eq 0) {
      if ($basicOnly) { [Console]::Out.WriteLine('ready-basic') }
      else { [Console]::Out.WriteLine('ready') }
      [Console]::Out.Flush()
    }
    try { $length = $reader.ReadInt32() } catch [IO.EndOfStreamException] { break }
    if ($length -lt 2 -or $length -gt ${MAX_DICTATION_BYTES} -or ($length % 2)) { exit 4 }
    $samples = $reader.ReadBytes($length)
    if ($samples.Length -ne $length) { exit 4 }
    $sequence++
    [Console]::Out.WriteLine((Read-SiaRecording $engine $samples $sequence))
    [Console]::Out.Flush()
  } finally {
    $engine.Dispose()
    if ($null -ne $samples) { [Array]::Clear($samples, 0, $samples.Length) }
    $samples = $null
  }
}
`;

function createDictationWorker({
  platform = process.platform, spawnImpl = spawn, timeoutMs = 45_000, startupTimeoutMs = 90_000,
} = {}) {
  let worker = null;

  function retire(state, unavailable = false, reason = "Windows could not transcribe that recording.") {
    if (!state || worker !== state) return;
    worker = null;
    clearTimeout(state.startup);
    clearTimeout(state.disconnectTimer);
    const request = state.request;
    state.request = null;
    if (request) {
      clearTimeout(request.timer);
      request.samples?.fill(0);
      if (unavailable) request.resolve({ unavailable: true });
      else request.reject(new Error(reason));
    }
    for (const waiter of state.readyWaiters || []) {
      clearTimeout(waiter.timer);
      if (unavailable) waiter.resolve(false);
      else waiter.reject(new Error("Windows speech recognizer did not start."));
    }
    state.readyWaiters?.clear();
    if (state.child.exitCode == null) state.child.kill();
  }

  function writeRequest(state) {
    const request = state.request;
    if (!request || !state.ready) return;
    // The recognizer counts only recordings actually written to its input.
    state.sequence++;
    const length = Buffer.alloc(4);
    length.writeUInt32LE(request.samples.length);
    try {
      state.child.stdin.write(length);
      state.child.stdin.write(request.samples);
      request.samples = null;
    } catch {
      retire(state);
    }
  }

  function readResponse(state, chunk) {
    if (state !== worker) return;
    state.buffer += chunk;
    if (state.buffer.length > 65536) return retire(state);
    const end = state.buffer.indexOf("\n");
    if (end < 0) return;
    // No pipelining. Extra output or a stale sequence number invalidates this process.
    if (end !== state.buffer.length - 1) return retire(state);
    const line = state.buffer.trim();
    state.buffer = "";
    if (!state.ready) {
      if (line === "ready-basic") console.warn("Windows speech is using ordinary dictation. Extra voice commands could not load.");
      else if (line !== "ready") return retire(state);
      state.ready = true;
      clearTimeout(state.startup);
      for (const waiter of state.readyWaiters) {
        clearTimeout(waiter.timer);
        waiter.resolve(true);
      }
      state.readyWaiters.clear();
      writeRequest(state);
      return;
    }
    const request = state.request;
    if (!request) return retire(state);
    let result;
    try { result = JSON.parse(line); } catch { return retire(state); }
    if (result?.sequence !== state.sequence || typeof result.text !== "string" ||
        !Number.isFinite(result.confidence) || result.confidence < 0 || result.confidence > 1 ||
        typeof result.review !== "boolean") return retire(state);
    clearTimeout(request.timer);
    state.request = null;
    request.resolve({ text: result.text.trim(), confidence: result.confidence, review: result.review });
  }

  function start() {
    if (worker) {
      clearTimeout(worker.disconnectTimer);
      worker.disconnectTimer = null;
      return worker;
    }
    const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", DICTATION_SCRIPT], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    const state = worker = { child, buffer: "", sequence: 0, ready: false, request: null, readyWaiters: new Set() };
    state.startup = setTimeout(() => retire(state), startupTimeoutMs);
    child.once("error", () => retire(state));
    child.once("close", code => retire(state, code === 3));
    child.stdin.on("error", () => retire(state));
    child.stdout.on("error", () => retire(state));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => readResponse(state, chunk));
    return state;
  }

  async function transcribePcm(encoded) {
    if (platform !== "win32") throw new Error("Windows dictation requires a Windows PC.");
    if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(MAX_DICTATION_BYTES / 3) * 4) {
      throw new Error("Invalid PC audio recording.");
    }
    if (worker?.request) throw new Error("PC dictation is busy.");
    const samples = Buffer.from(encoded, "base64");
    if (!samples.length || samples.length > MAX_DICTATION_BYTES || samples.length % 2 || samples.toString("base64") !== encoded) {
      throw new Error("Invalid PC audio recording.");
    }
    const state = start();
    return new Promise((resolve, reject) => {
      const request = state.request = { resolve, reject, samples, timer: null };
      request.timer = setTimeout(() => {
        if (state !== worker || state.request !== request) return;
        if (state.ready) {
          // A late transcript must never be confused with the next turn.
          return retire(state, false, "Windows could not transcribe that recording in time.");
        }
        // A cold speech process can take longer to start than one voice turn.
        // Discard the expired recording, but let Windows finish warming up.
        state.request = null;
        request.samples.fill(0);
        request.samples = null;
        reject(new Error("Windows dictation is still starting."));
      }, timeoutMs);
      writeRequest(state);
    });
  }

  function disconnectDictation() {
    const state = worker;
    if (!state || state.disconnectTimer) return;
    // Never carry a recording or a readiness check over to a new socket.
    // An idle helper has no microphone access and can avoid a cold Windows
    // startup if this same agent reconnects during a short network outage.
    if (state.request || state.readyWaiters.size || state.buffer) return retire(state);
    state.disconnectTimer = setTimeout(() => retire(state), 30_000);
    state.disconnectTimer.unref();
  }

  function warmDictation() {
    if (platform !== "win32") return;
    // Startup is optional. A later request can start a fresh process.
    try { start(); } catch {}
  }

  function waitForWarm(timeout = startupTimeoutMs) {
    const state = worker;
    if (platform !== "win32" || !state) return Promise.resolve(false);
    if (state.ready) return Promise.resolve(true);
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          state.readyWaiters.delete(waiter);
          reject(new Error("Windows speech recognizer did not start in time."));
        }, timeout),
      };
      state.readyWaiters.add(waiter);
    });
  }

  async function prepareDictation() {
    if (platform !== "win32") return { unavailable: true };
    if (worker?.request) throw new Error("PC dictation is busy.");
    start();
    return await waitForWarm() ? { ready: true } : { unavailable: true };
  }

  return { transcribePcm, warmDictation, waitForWarm, prepareDictation, disconnectDictation, closeDictation: () => retire(worker) };
}

module.exports = { createDictationWorker, ...createDictationWorker() };
