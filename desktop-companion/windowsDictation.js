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
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($english)
$stream = [IO.MemoryStream]::new()
try {
  [Console]::OpenStandardInput().CopyTo($stream)
  $stream.Position = 0
  $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 16, 1)
  $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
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
    $parts.Add($phrase.Text.Trim())
    $confidence = [Math]::Min($confidence, [double]$phrase.Confidence)
  }
  [PSCustomObject]@{ text = $parts -join ' '; confidence = $confidence; review = $review } | ConvertTo-Json -Compress
} finally {
  $engine.Dispose()
  $stream.Dispose()
}
`;

let inProgress = false;
async function transcribePcm(encoded) {
  if (process.platform !== "win32") throw new Error("Windows dictation requires a Windows PC.");
  if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(MAX_DICTATION_BYTES / 3) * 4) {
    throw new Error("Invalid PC audio recording.");
  }
  const samples = Buffer.from(encoded, "base64");
  if (!samples.length || samples.length > MAX_DICTATION_BYTES || samples.length % 2 || samples.toString("base64") !== encoded) {
    throw new Error("Invalid PC audio recording.");
  }
  if (inProgress) throw new Error("PC dictation is busy.");
  inProgress = true;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", DICTATION_SCRIPT], {
        windowsHide: true, timeout: 17000, stdio: ["pipe", "pipe", "ignore"],
      });
      let output = "";
      child.on("error", reject);
      child.stdin.on("error", () => {}); // An absent speech pack can close the pipe early.
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        output += chunk;
        if (output.length > 65536) child.kill();
      });
      child.once("close", code => {
        try {
          if (code === 3) return resolve({ unavailable: true });
          if (code !== 0) throw new Error("Recognition failed.");
          const result = JSON.parse(output);
          if (typeof result.text !== "string" || !Number.isFinite(result.confidence) || typeof result.review !== "boolean") {
            throw new Error("Incomplete PC recognition.");
          }
          resolve({ text: result.text.trim(), confidence: result.confidence, review: result.review });
        } catch {
          reject(new Error("Windows could not transcribe that recording."));
        }
      });
      child.stdin.end(samples);
    });
  } finally {
    inProgress = false;
  }
}

module.exports = { transcribePcm };
