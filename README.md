[**Download Sia Notch 1.4 for Android (APK, 53 MB)**](https://github.com/satnamsinghvohra20-art/SIA-AI/releases/download/sia-notch-v1.4/SiaNotch-1.4.apk) · [Release details](https://github.com/satnamsinghvohra20-art/SIA-AI/releases/tag/sia-notch-v1.4)

# Sia — Multi-Model Orchestrator

<!-- portfolio-summary:start -->
## Project overview
**About:** Multi-model AI assistant and orchestration platform with secure access controls and connected automation tools.
[Open SIA](https://sia-production-b745073e.up.railway.app/). Google sign-in is limited to the configured owner and one optional private invitation.
<!-- portfolio-summary:end -->

One chat box. SIA classifies requests and routes them through configured
OpenRouter models. The task classifier and route table are heuristics; model
availability, capability, response quality, and speed can vary by request.
The model picker uses OpenRouter's live catalog when it can reach it and falls
back to a curated list if it cannot.

Chat history and active task state are scoped to a browser session and stored
through the configured persistence backend. On a hosted deployment, reload and
restart durability depends on a configured database or persistent disk; see
**Memory & the task loop** below. Set `SIA_PASSWORD` before exposing a new
deployment to other people.

## Sign in to SIA

Choose **Continue with Google** on the home page. Owners receive chat,
memory and device tools. An invitation starts with separate chat history and
free text replies. This default chat-only role grants no access to owner conversations,
PC controls, WhatsApp, memory exports or companion pairing.
Free AI usage is shared. Greetings, simple two-integer calculations and
date or time queries in invited chat work without a model request. When the
free limit is reached, other questions may have to wait for the quota reset.
**Remember this device** keeps a session for up to 30 days. Sign out on shared devices.

The hosted server does not offer password login, public registration or a
user directory. The Google client must allow each account to sign in.

### Private owner configuration

The hosted deployment stores the Web client ID and the owner's stable
Google account identifier in a private `owner` record. After checking the
audience, issuer, expiry, nonce and verified email, SIA matches the
[Google subject identifier](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).
The server declines access if configuration or storage is unavailable.

For a migration, run `node --use-system-ca scripts/configureGoogleOwner.js`
from a trusted server console with the existing account store configured.
Provide `SIA_OWNER_EMAIL` in the environment for this command only. It must
match exactly one approved, previously verified Google member. The command
refuses to replace an existing owner. Keep all personal identifiers and
secrets out of version control.

### Optional private invitation

In a trusted server console, set `SIA_INVITE_EMAIL` for one command only.
Run `node --use-system-ca scripts/configureGoogleInvite.js allow` with the
same account database as SIA. Use one exact Gmail address. No invitation
email is sent. The first verified sign-in links the invitation to Google's
account identifier. Future attempts must match both the address and identifier.
Each invited session is checked separately from the owner's sessions.

To give this exact account full SIA owner access, supply the same address and run
`node --use-system-ca scripts/configureGoogleInvite.js promote`. This closes
existing chat-only sessions. A fresh verified Google sign-in opens the main
workspace. Both owners can control the same paired desktop and change its
pairing. Each verified owner has a separate chat history and memory that
follow that Google account across browsers. Browser companion connections
remain specific to the browser session. Signing out of one session leaves
the others active.

Before upgrading an existing installation, export each owner's earlier
browser-based history from its original session. Those histories are not
assigned automatically. See [second PC setup](docs/SECOND_PC_SETUP.md)
for recovery in a separate database before switching deployments.

To revoke, supply the same address and run
`node --use-system-ca scripts/configureGoogleInvite.js revoke`. This ends
the invited account's access, including any owner role. Revocation preserves
the stored chat record. A new invitation
starts with an empty history. The command refuses to replace an active invite.

The previous password and administration UI is reserved for the isolated loopback development
harness. It requires both `HOST=127.0.0.1` and the explicit `--local-accounts`
argument. Do not expose that harness or point it at production data.
Run `npm run smoke:owner` to test owner, invited and denied sign-ins, private
history and lost replies using simulated identities in a temporary profile.

After a Railway deploy, run `npm run smoke:hosted -- https://YOUR-SIA-HOST`
from the clean checkout you deployed. Replace the example URL with your
site's HTTPS origin. This check expects the Git revision, client version,
chat and voice scripts, private sign-in page and connected memory database
to match the SIA setup. It checks that signed-out visitors cannot use chats,
PC status or dictation. It sends no credentials or recordings. A successful
result still requires a separate signed-in test for the owner workspace.

## How it works

```
your message
     │
     ▼
classifier.js  ──► figures out the task category
                    (heuristic keyword match first, LLM fallback if unsure)
     │
     ▼
modelRegistry.js ──► category -> configured model route
     │
     ▼
openrouterClient.js ──► sends the request to that model via OpenRouter
     │
     ▼
your answer, tagged with which model handled it, persisted to brainStore
```

**Why OpenRouter?** It provides one API for model providers and model IDs
configured by this project. The live catalog is fetched at runtime when
available. The task router uses category and capability hints; it does not
benchmark every model or guarantee that a provider will accept a request.

## Setup

**Requirements:** Node.js 22.15.0 or newer.

```bash
# 1. Install the exact dependency versions used by the project
npm ci

# 2. Add your API key
# Windows PowerShell: Copy-Item .env.example .env
# macOS/Linux: cp .env.example .env
# then edit .env and paste your key from https://openrouter.ai/keys

# 3. Configure the owner in the private account store before starting
npm start
```

Open **http://localhost:3000**.

The server start commands use Node's system certificate store on the supported
Node.js versions. Normal HTTPS certificate verification remains enabled; this
lets Node trust certificates already installed for the computer or deployment.

## File attachments

Sia accepts PNG, JPEG, WebP, and GIF images up to 10 MB, plus text-based PDFs
up to 10 MB and 150 pages. PDF text is extracted and capped at 100,000
characters before it is sent to a model. Scanned PDFs without selectable text
are reported clearly; OCR is not included yet. CSV and TSV files are parsed
with quoted commas, escaped quotes, and quoted line breaks preserved. Excel
`.xlsx` workbooks are supported with up to 10 sheets, 1,000 rows and 64 columns
per sheet, and 100,000 extracted characters. Uploads are limited to 10 MB and
also pass archive decompression safeguards. Legacy `.xls` files are not
supported.

## Media generation

The default no-key Pollinations mode supports new images only, up to 768px,
and can be rate-limited. In chat or from the Device Control panel, a detected
image-generation request starts automatically in free mode and opens the ready
result in Media Studio. In Runway mode, chat fills the Media Studio prompt but waits for the user to press
Generate, which may spend provider credits. Media Studio also supports manual
generation in the selected mode. Video generation and uploaded-media editing
are disabled in free mode.

Choose **View generated image** on a saved reply to reopen a free image while
it is available. Reopening an image never requests another generation. Chat
history saves only the result ID. The running server keeps up to 32 MiB of free
image data for up to 48 hours. Older images can disappear sooner when the cache
fills or the server restarts. Deleting a chat also removes its temporary images.
Download a copy to keep it. Images generated directly in Media Studio without
a chat request are available through the studio only.

## Project structure

```
sia-ai/
├── brain.md                 # memory guide and static example
├── server/
│   ├── index.js             # Express server + API routes, auth + rate-limit wiring
│   ├── router.js            # orchestration: classify -> pick model -> call it
│   ├── classifier.js        # task classification (heuristic + LLM fallback)
│   ├── modelRegistry.js     # category -> configured model mapping (EDIT THIS to tune routing)
│   ├── openrouterClient.js  # thin wrapper around the OpenRouter API
│   ├── session.js           # per-browser session cookie -> isolated brain state
│   ├── auth.js               # session cookie and companion identity helpers
│   ├── accounts/             # private owner access and local development routes
│   └── memory/
│       ├── brainStore.js    # persistence: chat history, task/plan state, atomic writes
│       └── loop.js          # standalone autonomous task loop (multi-step, resumable)
├── data/
│   └── sessions/<id>/       # one brain-state.json + brain.md per session (git-ignored)
├── client/
│   ├── index.html            # owner workspace, served after login
│   ├── owner-login.html      # Google-only sign-in screen
│   ├── style.css
│   └── app.js                 # owner chat UI and history
├── .env.example
├── .gitignore
└── package.json
```

## Memory & the task loop

**Interactive chat** persists automatically — no setup needed. Every message
and reply is saved via `brainStore.js`; reload the page or restart the
server and `/api/history` restores the conversation. Once history passes 20
messages, the oldest ones get folded into a rolling summary instead of
growing forever, so token cost stays bounded on long conversations.

Use **Previous chats** to reopen a conversation, or search within that menu
to find matching messages from older transcripts. Search results stay scoped
to the signed-in browser session and open the conversation containing the match.
Use the pencil beside a chat to give it a memorable title; titles are saved with
the same persistent conversation index. Pin important chats with the star button
to keep them at the top of the list.

**Autonomous multi-step tasks** use the standalone loop:

```bash
node server/memory/loop.js "your goal, e.g. research competitors and draft a comparison doc"
```

It breaks the goal into steps, executes one per cycle through Sia's normal
router, and writes state to disk after every single step. If it crashes or
you kill it mid-run, re-run the same command — it resumes from the first
unfinished step instead of starting over. A step that fails gets logged
under `blockers` in the private session snapshot and the loop moves on.

Read `sessions/cli/brain.md` in your SIA data directory to check the current
task, plan, decisions and blockers. Keep that file private. The root
`brain.md` is a tracked reference guide.

## Auth & sessions

Production still requires `SIA_PASSWORD` as a server setting for internal
compatibility. It does not grant hosted access. Keep `SESSION_SECRET` and
other configuration private. Never commit `.env`.

SIA checks the opaque `sia_auth` cookie against active owner sessions.
Signing out revokes the current session. Up to 20 sessions can be active.
The separate `sia_session` cookie identifies the browser's chat and task
history. Hosted voice requests also require the Google owner session.
Password-only standalone voice clients cannot access the hosted routes.

## Customizing the routing

Everything about "who does what" lives in `server/modelRegistry.js`. To change
which model handles a category, change its `model` string to an available
OpenRouter model id (browse them at https://openrouter.ai/models). Automatic
routing uses the task classifier's category and this registry; the model
catalog in the UI is refreshed from OpenRouter so retired models are not
offered when the live catalog is available.

To add a whole new category (e.g. "translation" or "legal"):
1. Add an entry to `MODEL_REGISTRY` in `modelRegistry.js`
2. Add matching keywords to `CATEGORY_KEYWORDS` in `classifier.js`

## Manual override

The dropdown next to the input box lets you force a specific category instead
of trusting auto-routing — useful for testing or when you know exactly which
model you want.

**Council mode** runs the specialist model IDs configured in
`server/consensusEngine.js` in parallel, then uses a synthesis model to combine
successful replies. Provider failures can reduce the number of perspectives.
This combines responses at the orchestration layer; it does not merge model
weights.

## MCP tool servers

SIA supports configured MCP servers that use the Streamable HTTP transport.
Tools are discovered from the live server and called with JSON-RPC; saved
placeholder tool definitions are not executed. A tool is treated as risky and
requires approval by default. Only mark a tool safe in `toolRisks` when you
trust that server and have checked that the tool cannot change external data.

Add a server through the authenticated `POST /api/mcp/servers` endpoint:

```json
{
  "server": {
    "name": "my-tools",
    "url": "https://mcp.example.com/mcp",
    "enabled": true,
    "authEnv": "SIA_MCP_MYTOOLS_TOKEN",
    "authHeader": "Authorization",
    "authScheme": "Bearer",
    "toolRisks": { "lookup": "safe" }
  }
}
```

Set any credential in the server environment under a dedicated `SIA_MCP_*`
variable. SIA does not save raw credentials in its MCP configuration or return
them from the configuration endpoint. Hosted servers must use HTTPS and
resolve to public IP addresses; HTTP is allowed only for a local development
server. SIA pins the validated server address, rejects redirects, applies
timeouts and response-size limits, and omits remote image/audio payloads from
tool results. The runtime configuration is stored in `data/mcp_servers.json`;
on a hosted service without a persistent volume, re-add it after a deployment.

The client supports the MCP `2025-03-26`, `2025-06-18`, and `2025-11-25`
protocol versions over Streamable HTTP. It does not currently launch stdio
servers or connect to the deprecated HTTP+SSE transport.

## Next steps you might want to add

- **More launch hardening** — request timeouts, model fallback, spend limits,
  and structured cost/latency tracking
- **Cost tracking** — OpenRouter returns token usage per call; log it per category
- **Model evaluation** — compare candidate models on representative tasks;
  OpenRouter usage rankings measure adoption, not per-task accuracy
- **Account recovery** — document a private recovery process for loss of owner access
- See `FEATURES.md` for a fuller prioritized backlog

## Device Control

A "Device Control" button in the header opens a panel for computer, browser,
and phone tasks. When SIA runs locally, supported computer actions use that
machine. On a hosted deployment, computer actions go through the paired SIA
Desktop Companion; browser tasks use the browser companion, and phone tasks
require the Android companion. The device agent
(`server/deviceControl/agentLoop.js`) can run up to 50 tool steps per request.

On Windows, pair the Desktop Companion from SIA. After pairing succeeds, SIA
automatically adds a shortcut so the companion reconnects after this Windows
user signs in. Existing installations can recreate the shortcut with
`powershell -ExecutionPolicy Bypass -File scripts/installDesktopCompanionStartup.ps1`.
The shortcut starts the companion hidden and reuses its locally saved pairing
credential; it does not put the credential in the startup command.

Windows dictation can start faster with an existing PowerShell 7 installation.
The desktop companion looks for `PowerShell\7\pwsh.exe` under Program Files.
To prefer a different installed copy, put its full local path on one line in
`%LOCALAPPDATA%\SIA\speech-pwsh.txt` on that PC. Use only a trusted Microsoft
installation under Program Files with `System.Speech.dll` beside the executable.
Remove the preference file to restore automatic selection. The companion reads
the setting when starting a new speech worker.

If the optional runtime is absent, fails to launch, or fails to report readiness
within 10 seconds, the companion uses Windows PowerShell. This startup fallback
only runs before any audio is sent to a worker. A failure during transcription
ends that attempt without replaying the recording.

To use hosted SIA on another Windows PC, follow the [second-PC setup guide](docs/SECOND_PC_SETUP.md).
If a computer is already connected, select **Pair another PC**. Completing the new pairing switches the owner's sessions to the new PC and revokes the previous PC's automatic reconnect. An updated companion reports its computer name to Device Control.
The second PC needs its own local companion for PC control; website tasks also
need the browser extension. Chat alone needs only a browser and sign-in.

**Safety model, enforced server-side (not just by prompting):**
- Every action is either `safe` (runs immediately) or `risky` (file access or
  changes, shell commands, clipboard access, messages, calls, or power state)
  — see `server/deviceControl/actionRegistry.js`. Risky actions pause for an
  Approve/Deny choice; direct fast dispatch defers them to the same gate.
- File actions are sandboxed to `SIA_DEVICE_ROOT` (defaults to
  `data/device/files/`) — a path that resolves outside that folder is
  rejected, not executed.
- Shell commands exist and require explicit approval before execution.
  `run_script` can also invoke registered scripts from
  `server/deviceControl/scripts/`.
- Short commands beginning with `Message`, `Text`, `Msg` or `WhatsApp`
  default to WhatsApp. Use a colon after the exact displayed name or full
  international number, especially when the message starts with digits.
  Examples include `Message Priya Sharma: Meet at 5:30?` and
  `Message +1 202 555 0112: 2 seats, please.` A clear greeting also works,
  as in `Message Sam Lee Hi, are you free?`
  Direct requests in chat, Live Voice, Device Control and Customer follow-up
  send after the recipient check. An unclear recipient stops the action.
  Keep SIA Companion connected in the same browser with WhatsApp Web
  signed in, or use a paired Android companion. SIA reuses the open
  WhatsApp Web tab. If the extension disconnects, choose **Reconnect to SIA**
  in its popup and check Device Control. If the send result is uncertain,
  check WhatsApp before retrying.
  The parser accepts
  Devanagari, Gurmukhi, Arabic-Indic and Persian digits in phone numbers.
  Digits in the message keep their original formatting.
  Model-generated actions and calls retain their review step. Android actions
  require the paired Android companion.
- Device-control tasks are tied to your signed session cookie the same way
  chat history is — another session can't see or approve your pending
  actions.

To add a new action: write a handler function in
`server/deviceControl/handlers/`, then register it (name, description,
JSON-schema params, and `risk` level) in `actionRegistry.js`.

## Voice input and device actions

SIA sends recognized speech through the same task and approval checks as typed
requests. Allow microphone access in your browser. The **Mic** selector above
the chat applies to chat, Device Control and SIA Live. It remembers your choice
in this browser.

- **Check mic** lets you select a microphone and run a six-second level check
  in this browser. The check measures input locally. It never saves audio,
  requests a transcript or submits a task. A signal confirms only that the
  browser received sound. If a saved device is disconnected, choose another
  input or **Browser default**. The level is the highest measured RMS level in dBFS.
- **Automatic** keeps browser recognition for Live Voice where available.
  When you select a specific input, Live Voice uses a recording from that
  device because native recognition can use the browser's default mic.
  Chat, Device Control and recorded Live Voice requests in Automatic mode use
  the server's configured speech providers, which may consume credits.
- **Windows PC · English** transcribes with the paired Windows computer's
  installed English speech recognizer. Audio travels through the SIA server
  to the PC. This option uses no external speech-to-text service and does
  not fall back to one when the PC is unavailable. The desktop helper reads
  the submitted recording, without opening the PC's microphone. Your browser
  still needs microphone access. The updated companion loads the first speech
  grammar when it connects. While Windows starts, the browser keeps your
  recording locally and shows a waiting message. You can cancel during this
  wait. If the PC reconnects after the check, repeat your request so the audio
  only goes to the connection that was checked. Each recording gets a fresh
  recognizer. The helper closes on disconnect. Older companions keep their
  original transcription behavior until restarted from the updated files.

Wait for **Listening** before speaking. On a busy PC, the live sound meter
can miss words already in the recording. If it times out in Windows PC mode,
chat and Device Control check that recording again in your browser. A recovered
phrase is transcribed on the paired PC and left for review. Check the words
before choosing **Send** or **Run**. Automatic mode does not upload recordings
that the meter marked as silent.

After updating the repository on a previously paired Windows PC, run
`node scripts/startDesktopCompanion.js` once to load the updated helper.
On a new PC, use **Device Control → Pair this PC**. If Windows is unsure,
review the editable words before choosing Send or Run. Live Voice asks you to
repeat the request. Recognition can still make mistakes, especially with
names and numbers.

On Windows with English speech and Chrome installed, `npm run smoke:pc-voice`
uses a synthesized voice in a temporary browser profile. The test exercises
recording, automatic stopping, Windows transcription and task dispatch with
a simulated window list. It never uses your real microphone.

Run `npm run smoke:owner-pc` on Windows to check a complete read-only task.
It uses a temporary Google identity, generated speech, an isolated local server
and a separate desktop pairing that can only read system information. The test
compares the reply with Windows and reloads the chat to check saved history.

| Device | How it's controlled | Setup |
|---|---|---|
| **This computer** | Registered desktop and UI actions through the local SIA process or Desktop Companion | A local process/companion must be installed and running; supported actions depend on the operating system |
| **Your Android phone** | `mobile_tap` / `mobile_type` / `mobile_open_app` / `mobile_read_screen` — forwarded to a companion app's Accessibility Service | Build & pair `/android-companion` — see its README |
| **Your iPhone** | Voice remote only (`/api/voice-command`) — iOS doesn't allow cross-app automation for any app, including this one | Set up the Shortcut in `/ios-companion` |

**Optional standalone continuous voice service:**

```bash
npm install                      # node-record-lpcm16 is optional
cp .env.example .env             # configure a speech-to-text provider
node server/voice/voiceAgent.js
```

Set `GROQ_API_KEY` or `OPENAI_API_KEY` for transcription. If both are set,
SIA tries Groq first and falls back to OpenAI after an error or a 15-second
timeout. `ELEVENLABS_API_KEY` is optional for spoken replies; when it is
missing or unavailable, SIA uses Windows Speech, macOS `say`, or an installed
Linux speech engine (`spd-say`, `espeak-ng`, or `espeak`). On Linux, install
one of those engines to hear replies. Without a local speech engine, SIA logs
and reports the audio-output failure instead of silently claiming it spoke.

Once started locally, the service listens for speech directly, without a wake
word. It records an utterance until 1.2 seconds of silence or a three-minute
capture limit, then:

1. transcribes what you said,
2. decides if it's a device task or a plain question,
3. for supported device tasks, runs actions through the same permissioned
   agent loop as the Device Control panel,
4. saves the recognized request and result in `VOICE_SESSION_ID` chat history,
   syncing it to the configured memory database when available, and
5. returns a final result and speaks it through the configured provider or
   local speech engine.

Actions that need owner approval pause and are announced as waiting; review
and approve them in the SIA chat before they continue. A failed speech or model
request is reported as a failure instead of being presented as a completed task.

This process calls the local router and agent loop directly. It therefore
needs the server and voice service configured on the same machine. Keep the
process running only while you want continuous microphone listening.

**Browser voice:** click **Sia Live** and allow microphone access. SIA listens
for requests directly while Live Voice is open; you do not need to say a wake
word. A finalized request is submitted after a short pause (about two seconds);
interim-only recognition waits a little longer so it can finish updating. It
pauses capture while SIA thinks or speaks, and you can mute or close Live Voice
to stop listening. Browser support, recognition accuracy,
microphone permissions, and background-tab behavior vary; this does not wake a
closed browser.

`/api/voice-command` accepts text requests when authentication and an AI
provider are configured. The Android companion can use its on-device speech
recognition to send such requests; availability depends on that device and app.
# Chat history and memory persistence

SIA archives each session's complete chat transcript and loads the latest messages first, with older messages available through **Load older messages**. Relevant earlier messages and the session's knowledge graph are supplied to the model as recall context. Sessions keep separate histories and facts.

For hosted deployments, set `SIA_DATA_DIR` to a persistent disk mount path, or use a platform-provided `RAILWAY_VOLUME_MOUNT_PATH`. Without a persistent volume, a host may erase chat history and memory when it replaces the app container. Keep `SIA_PASSWORD` enabled on any public deployment because transcripts and memory are private to the authenticated session.

As an alternative to a mounted disk, set `NEON_DATABASE_URL` to a Neon PostgreSQL connection string. SIA stores only the knowledge graph, conversation index, task state, and chat transcripts in the `sia_memory_files` table; device files, uploads, and credentials are excluded. The app restores these files before serving authenticated routes and waits for database writes before completing responses. Neon Free currently has storage and compute limits, so monitor its dashboard if your chat archive grows.

### Private memory backup and recovery

**One session.** The download in **Memory Graph → Download backup** is a plaintext JSON file. Keep it outside the checkout and protect it like the conversations it contains. Validate it offline with `node scripts/importNeonMemoryBackup.js <file> --check-only`. To import, set the intended target in `NEON_DATABASE_URL` and run the same command without `--check-only`. The transaction stops if any keys already exist. Use `--replace-existing` only after checking the target and backing up its current contents. It overwrites matching keys, including the conversation list.

**All stored sessions on Windows.** The following commands use Windows account protection for the contents of the configured database's `sia_memory_files` table. They cover chat histories, indexes, knowledge and brain state. Keep separate recovery arrangements for credentials, accounts, paired devices and any other data. Anyone running programs under the same Windows account may be able to open the copy. Losing the profile can prevent recovery.

1. From this directory, run `node --use-system-ca scripts/memorySnapshot.js create <private-folder>` with the source configured in `NEON_DATABASE_URL` or `DATABASE_URL`. Choose a folder outside the checkout. The utility reads the table once and verifies the encrypted file against the original bytes.
2. Verify a file later under the same Windows profile with `node scripts/memorySnapshot.js verify <file.dpapi>`. This is an offline check.
3. To rehearse recovery, point `SIA_RESTORE_DATABASE_URL` at a separate, empty Neon database and run `node --use-system-ca scripts/memorySnapshot.js restore <file.dpapi>`. The target must have no `sia_memory_files` table. Creation and import run together in a transaction. Use a separate test instance with an empty data directory to check restored chats before switching any live service.

Keep database URLs out of command arguments, logs and Git. A manual snapshot is a point-in-time copy. Keep separate recovery arrangements in case you lose the PC or the Windows profile.

### Daily encrypted memory backups on Windows

Run `scripts\installDailyMemoryBackup.ps1 -BackupRoot "C:\path\to\private\backups"` from PowerShell in this checkout after installing the locked dependencies. Use the same Windows account used for recovery. Choose a private, existing backup directory outside the repository, owned by this account. Disable inherited access on that folder and allow only your account, SYSTEM and Administrators. The installer checks the directory permissions.

The **SIA Daily Encrypted Memory Backup** task runs at 9 AM local time and at sign-in. It requires this Windows account to be signed in. Windows can catch up missed starts and is configured to retry failures up to three times at 30-minute intervals. It does not wake the PC. A verified copy with a matching checksum for the local day prevents a second database read. To test immediately, select the task in Windows Task Scheduler and choose **Run**.

The task uses a private copy of the reviewed utility and its required modules in `BackupRunner`. Keep Node.js installed, the backup directory in place and the original checkout's `.env` configured with a Neon database URL. The password and URL stay out of the task arguments. The schedule requires no additional paid service. Database usage counts against the existing plan.

- Check `Automatic\status.json` for the last attempt and Task Scheduler for its result. A missing or stale status file can mean Windows did not launch the task.
- The task retains the newest 30 checksum-valid daily files in `Automatic`. It leaves manual snapshots and unrecognized or damaged files alone. The filename checksum detects changed bytes. Use `node scripts/memorySnapshot.js verify "<path-to-daily-file>"` to check decryption and structure.
- Disable the task in Task Scheduler to pause it. To update the pinned utility, stop and remove the task, keep the backup files, rename the old `BackupRunner` folder and reinstall from a reviewed checkout.

OpenRouter paid inference stays disabled by default (`SIA_FREE_ONLY=true`). If you explicitly opt in with `SIA_FREE_ONLY=false`, configure Neon and `SIA_DAILY_SPEND_LIMIT_USD` (default `$0.25`) for the durable daily ledger. Each paid text request is rate-capped against the remaining allowance; paid image/audio inputs are rejected by this guard. Requests without usage cost are held against the day’s allowance rather than treated as free. This guard covers OpenRouter chat completions, not Runway, ElevenLabs, or other paid services.

## Pair this PC with hosted SIA

When SIA runs on Railway or another host, its server cannot directly control your computer. Pair the PC once from an authenticated SIA session by choosing **Pair this PC** and running the short-lived command from the repository folder on the computer you want to control. The generated command uses the system certificate store on Node versions that support it, while remaining compatible with the documented Node.js 22.15+ requirement. Keep the one-time token private. The companion connects outbound to SIA and accepts only supported device actions. After this owner-level pairing, other authenticated sessions on the same SIA installation can reuse that connected PC automatically. Close the companion process to disconnect this computer. To reconnect with the saved credential, run `node scripts/startDesktopCompanion.js` from the project folder.

If Ollama is installed on that PC and at least one model is downloaded, hosted SIA can use the paired computer for local text generation and device-agent tool calls after its cloud models fail. For example, install Ollama, run `ollama pull qwen3:4b-instruct`, then reconnect the desktop companion. SIA prefers `qwen3:4b-instruct`; if it is missing, it tries the older `qwen3:4b` before another installed model. Set `SIA_LOCAL_MODEL` to choose a different installed model. This fallback sends text conversation context over the authenticated companion connection to Ollama on the paired PC; image/audio attachments are not sent to this text model. The PC and companion must stay online, and a local model can be slower or less capable than a working hosted model. Ollama inference uses local hardware and does not require OpenRouter credits.
