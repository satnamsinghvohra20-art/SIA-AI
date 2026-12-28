const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { logStructuredEvent } = require("../structuredLogger");

const DEFAULT_VOICE_ID = "Xb7hH8MSUJpSbSDYk0k2";
const DEFAULT_TIMEOUT_MS = 15_000;

function run(cmd, args, { timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err) => (err ? reject(err) : resolve()));
  });
}

function psSingleQuoted(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function playFile(filePath, platform = os.platform(), runCommand = run) {
  if (platform === "darwin") {
    await runCommand("afplay", [filePath]);
    return;
  }
  if (platform === "win32") {
    const safePath = psSingleQuoted(filePath);
    const primary = `
Add-Type -AssemblyName presentationCore
$player = New-Object System.Windows.Media.MediaPlayer
$player.Open([System.Uri]${safePath})
$player.Play()
$timeout = 0
while (!$player.NaturalDuration.HasTimeSpan -and $timeout -lt 30) {
  Start-Sleep -Milliseconds 100
  $timeout++
}
if ($player.NaturalDuration.HasTimeSpan) {
  $duration = [int]($player.NaturalDuration.TimeSpan.TotalMilliseconds + 300)
  Start-Sleep -Milliseconds $duration
} else {
  Start-Sleep -Seconds 3
}
$player.Close()`;
    try {
      await runCommand("powershell.exe", ["-NoProfile", "-Command", primary]);
      return;
    } catch (primaryError) {
      const fallback = `$wmp = New-Object -ComObject WMPlayer.OCX; $m = $wmp.newMedia(${safePath}); $wmp.currentPlaylist.appendItem($m); $wmp.controls.play(); Start-Sleep -Seconds 3`;
      try {
        await runCommand("powershell.exe", ["-NoProfile", "-Command", fallback]);
        return;
      } catch (fallbackError) {
        fallbackError.code = "VOICE_PLAYBACK_FAILED";
        throw fallbackError;
      }
    }
  }

  const players = ["ffplay", "mpg123", "paplay", "aplay"];
  for (const player of players) {
    try {
      const args = player === "ffplay"
        ? ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath]
        : [filePath];
      await runCommand(player, args);
      return;
    } catch {
      // Continue to the next installed player.
    }
  }
  const error = new Error(`No audio player found (${players.join(", ")}).`);
  error.code = "VOICE_PLAYBACK_UNAVAILABLE";
  throw error;
}

async function speakLocally(text, platform = os.platform(), runCommand = run) {
  if (platform === "win32") {
    // Base64 keeps spoken text out of PowerShell's source code and prevents
    // quotes or punctuation in a reply from changing the command.
    const encodedText = Buffer.from(text, "utf16le").toString("base64");
    const script = `Add-Type -AssemblyName System.Speech; $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; $synth.Rate = 1; $synth.Speak([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedText}'))) `;
    await runCommand("powershell.exe", ["-NoProfile", "-Command", script]);
    return;
  }
  if (platform === "darwin") {
    await runCommand("say", [text]);
    return;
  }

  for (const speaker of ["spd-say", "espeak-ng", "espeak"]) {
    try {
      await runCommand(speaker, [text]);
      return;
    } catch {
      // Continue to the next installed speech engine.
    }
  }
  const error = new Error("No local speech engine is available.");
  error.code = "VOICE_OUTPUT_UNAVAILABLE";
  throw error;
}

function createSpeaker({
  platform = os.platform(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  writeTemp = (filePath, data) => fs.writeFile(filePath, data),
  deleteTemp = (filePath) => fs.unlink(filePath),
  play = (filePath) => playFile(filePath, platform),
  speakLocal = (text) => speakLocally(text, platform),
  logEvent = logStructuredEvent,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  tempDir = os.tmpdir(),
} = {}) {
  return async function speak(text) {
    const utterance = String(text || "").trim();
    if (!utterance) return;

    const apiKey = env.ELEVENLABS_API_KEY;
    if (apiKey && typeof fetchImpl === "function") {
      const voiceId = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
      let tmpFile;
      try {
        const response = await fetchImpl(
          `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
          {
            method: "POST",
            headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              text: utterance.slice(0, 1000),
              model_id: "eleven_turbo_v2_5",
              voice_settings: { stability: 0.5, similarity_boost: 0.75 },
            }),
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        if (!response.ok) {
          const error = new Error(`TTS provider returned HTTP ${response.status}.`);
          error.code = "TTS_PROVIDER_REJECTED";
          throw error;
        }
        const audio = Buffer.from(await response.arrayBuffer());
        if (!audio.length) {
          const error = new Error("TTS provider returned empty audio.");
          error.code = "TTS_EMPTY_AUDIO";
          throw error;
        }
        tmpFile = path.join(tempDir, `sia-tts-${crypto.randomUUID()}.mp3`);
        await writeTemp(tmpFile, audio);
        await play(tmpFile);
        return;
      } catch (error) {
        logEvent("voice.output", {
          action: "elevenlabs",
          status: "fallback",
          code: error?.code || "TTS_PROVIDER_FAILED",
        });
      } finally {
        if (tmpFile) {
          try {
            await deleteTemp(tmpFile);
          } catch {
            logEvent("voice.output", { action: "temp_cleanup", status: "failed", code: "TTS_TEMP_CLEANUP_FAILED" });
          }
        }
      }
    } else if (apiKey) {
      logEvent("voice.output", { action: "elevenlabs", status: "fallback", code: "TTS_FETCH_UNAVAILABLE" });
    }

    await speakLocal(utterance);
  };
}

const speak = createSpeaker();

module.exports = {
  DEFAULT_TIMEOUT_MS,
  createSpeaker,
  playFile,
  run,
  speak,
  speakLocally,
};
