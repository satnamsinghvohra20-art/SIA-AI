# Sia — Multi-Model Orchestrator

<!-- portfolio-summary:start -->
## Project overview
**About:** Multi-model AI assistant and orchestration platform with secure access controls and connected automation tools.
**Deployment:** Hosted at https://sia-production-b745073e.up.railway.app. Configure SIA_PASSWORD and private AI-provider credentials before hosting another copy.
<!-- portfolio-summary:end -->

One chat box. Every message gets classified and routed to whichever AI model
is currently best suited for that kind of task — coding to Claude, deep
reasoning to o3, research to Perplexity Sonar, vision to Gemini, and so on.

Sia also remembers — chat history and any active multi-step task persist to
disk per-session (`brain.md` / `data/sessions/<id>/`), so a page reload or
server restart never loses context, and two users never share one brain.
Add `SIA_PASSWORD` to `.env` before deploying this anywhere reachable by
others — see **Auth & sessions** below.

## How it works

```
your message
     │
     ▼
classifier.js  ──► figures out the task category
                    (heuristic keyword match first, LLM fallback if unsure)
     │
     ▼
modelRegistry.js ──► category -> best model for that category
     │
     ▼
openrouterClient.js ──► sends the request to that model via OpenRouter
     │
     ▼
your answer, tagged with which model handled it, persisted to brainStore
```

**Why OpenRouter?** It's a single API that proxies hundreds of models — OpenAI,
Anthropic, Google, Meta, DeepSeek, Mistral, Qwen, xAI, and more — so you get
one key instead of juggling a dozen provider accounts. Swap any model in
`server/modelRegistry.js` any time a better one comes out.

## Setup

**Requirements:** Node.js 22.13.0 or newer.

```bash
# 1. Install dependencies
npm install

# 2. Add your API key
# Windows PowerShell: Copy-Item .env.example .env
# macOS/Linux: cp .env.example .env
# then edit .env and paste your key from https://openrouter.ai/keys

# 3. Run it
npm start
```

Open **http://localhost:3000**.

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

## Project structure

```
sia-ai/
├── brain.md                 # human-readable memory spec + live CLI-session snapshot
├── server/
│   ├── index.js             # Express server + API routes, auth + rate-limit wiring
│   ├── router.js            # orchestration: classify -> pick model -> call it
│   ├── classifier.js        # task classification (heuristic + LLM fallback)
│   ├── modelRegistry.js     # category -> best model mapping (EDIT THIS to tune routing)
│   ├── openrouterClient.js  # thin wrapper around the OpenRouter API
│   ├── session.js           # per-browser session cookie -> isolated brain state
│   ├── auth.js               # password gate + signed auth cookie
│   └── memory/
│       ├── brainStore.js    # persistence: chat history, task/plan state, atomic writes
│       └── loop.js          # standalone autonomous task loop (multi-step, resumable)
├── data/
│   └── sessions/<id>/       # one brain-state.json + brain.md per session (git-ignored)
├── client/
│   ├── index.html            # includes the login overlay
│   ├── style.css
│   └── app.js                 # chat UI; loads history, handles login/401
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
under `blockers` in `brain.md` and the loop moves on, instead of dying.

Read `brain.md` any time to see exactly what Sia is doing — current task,
plan checklist, decision log, and any blockers needing your attention.

## Auth & sessions

Set `SIA_PASSWORD` in `.env` and private `/api/*` routes require a signed
`sia_auth` cookie — a login overlay appears in the UI automatically. Public
routes are `/api/login`, `/api/logout`, `/api/auth-status`, `/api/health`,
`/api/models`, and `/api/tts/config`. Model health and account-quota telemetry
at `/api/models/health` is private. The standalone
`/api/voice-command` route uses the same password in an `X-Sia-Password`
header. By default Sia binds only to `127.0.0.1` for local use. If you configure `HOST` to a
non-loopback address or run in production, `SIA_PASSWORD` is required before
the server starts. Never commit `.env`; use `.env.example` as a blank template.

Every browser gets its own signed `sia_session` cookie on first visit, and
that id is what isolates one person's chat/task history from another's —
there's no separate "accounts" system, just per-browser state. Chat, file
processing, voice transcription, and paid voice output are rate-limited
(60 requests / 15 min by default); `/api/login` is
limited tighter (10 attempts / 15 min) against brute-forcing the password.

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

**Council mode** asks Claude Sonnet 5.5, Gemini 4 Carbon, and DeepSeek V4.1
Flash for independent perspectives in parallel, then uses the default model
to synthesize them. This combines answers at the orchestration layer; it does
not merge or copy model weights.

## Next steps you might want to add

- **More launch hardening** — request timeouts, model fallback, spend limits,
  and structured cost/latency tracking
- **Cost tracking** — OpenRouter returns token usage per call; log it per category
- **Model evaluation** — compare candidate models on representative tasks;
  OpenRouter usage rankings measure adoption, not per-task accuracy
- **Real user accounts** — current auth is one shared password, not per-person logins; fine for a small team, not for public signup
- See `FEATURES.md` for a fuller prioritized backlog

## Device Control

A "Device Control" button in the header opens a panel for computer, browser,
and phone tasks. When SIA runs locally, supported computer actions use that
machine. On a hosted deployment, computer actions go through the paired SIA
Desktop Companion; browser tasks use the browser companion, and phone tasks
require the Android companion. The device agent
(`server/deviceControl/agentLoop.js`) can run up to 50 tool steps per request.

On Windows, pair the Desktop Companion once from SIA, then run
`powershell -ExecutionPolicy Bypass -File scripts/installDesktopCompanionStartup.ps1`
to reconnect it automatically after this Windows user signs in. The shortcut
starts the companion hidden and reuses its locally saved pairing credential;
it does not put the credential in the startup command.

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
- WhatsApp Web reuses the existing tab through the browser companion when
  available; Android WhatsApp and other phone actions require the paired
  Android companion. Messaging and calling require approval before sending.
- Device-control tasks are tied to your signed session cookie the same way
  chat history is — another session can't see or approve your pending
  actions.

To add a new action: write a handler function in
`server/deviceControl/handlers/`, then register it (name, description,
JSON-schema params, and `risk` level) in `actionRegistry.js`.

## Voice control — one command, does the task, talks back

This is the "control everything by voice" layer, and it's what the
WhatsApp/Instagram/call actions above are built on — there's no per-app
API or token anywhere in this project. It drives the **operating system
directly**, on whichever device it's running on, the same way a person
would with a mouse/keyboard/finger. That's what makes it work in apps
that don't have a public API at all.

| Device | How it's controlled | Setup |
|---|---|---|
| **This PC/Mac/Linux box** | `ui_click` / `ui_type` / `ui_press_key` / `ui_scroll` — OS-level input simulation (PowerShell / AppleScript / xdotool) | Built in, nothing extra to install (Linux needs `xdotool`) |
| **Your Android phone** | `mobile_tap` / `mobile_type` / `mobile_open_app` / `mobile_read_screen` — forwarded to a companion app's Accessibility Service | Build & pair `/android-companion` — see its README |
| **Your iPhone** | Voice remote only (`/api/voice-command`) — iOS doesn't allow cross-app automation for any app, including this one | Set up the Shortcut in `/ios-companion` |

**Always-listening wake word (runs on the PC):**

```bash
npm install                      # ws is required; picovoice/node-record are optional
cp .env.example .env             # fill in PICOVOICE_ACCESS_KEY + PICOVOICE_KEYWORD_PATH
                                  # (free, from https://console.picovoice.ai) and
                                  # GROQ_API_KEY or OPENAI_API_KEY for transcription
node server/voice/voiceAgent.js
```

Say the wake word, then your instruction — e.g. *"open Chrome and search
for flight prices to Goa"* or *"tell my phone to open WhatsApp and read
the screen."* It:

1. transcribes what you said,
2. decides if it's a device task or a plain question,
3. for device tasks, runs it step by step through the same agent loop as
   the Device Control panel — narrating **each completed step out loud**
   as it happens (not silence until the very end),
4. speaks the final result when done.

This process talks to the router/agent loop directly (no HTTP hop), so
run it on the same machine as the server, or point it at a remote server
by adapting it to hit `/api/voice-command` instead if you split them
across machines.

**Browser wake word:** click **Sia Live** once and allow microphone access. While
that SIA tab remains open, it listens for **“Sia”**, then listens for your
instruction. After replying, it waits for **“Sia”** again. The browser's
speech-recognition service handles recognition; this does not wake a closed or
backgrounded browser. For a PC-level wake word outside the browser, use the
Picovoice voice agent above.

**No wake-word setup yet?** `/api/voice-command` (text in, spoken-ready
text out) works standalone right now — that's what both the iOS Shortcut
and the Android app's own on-device speech recognition can hit directly,
without the Picovoice/Groq setup above.
"# SIA-AI" 

## Recent changes (device control + voice)

- **Fixed a real bug**: after approving a risky action (e.g. "yes, send that
  WhatsApp message"), the resume step was losing track of which session's
  phone to use, so the very action you'd just approved would fail. Fixed
  in `agentLoop.js`.
- **WhatsApp, calls, and Instagram are now free-only, phone-only** —
  removed Twilio/Meta Graph API entirely. Every step drives your real
  paired phone (Accessibility Service), no tokens, no accounts, no paid
  fallback sitting around unused. If no phone is paired, these actions
  fail with a clear message telling you to pair one — they don't silently
  reach for a paid API instead. See `handlers/whatsapp.js`,
  `handlers/calls.js`, `handlers/instagram.js`.
- Added a new `mobile_open_url` / `open_url` command (server + companion
  app) so Sia can jump straight into a WhatsApp chat or the dialer via a
  link instead of tapping through screens — **this requires rebuilding and
  reinstalling `/android-companion`** for it to actually work; until you
  do, `open_url` calls will fail with "Unknown command type" on an
  already-installed older build of the app.
- The Device Control panel now has its own microphone button — free,
  continuous browser speech recognition (no time/word cutoff), auto-runs
  your instruction after a beat of silence so you don't have to tap Run.
  Replies are spoken back automatically using the same free browser voice
  (or ElevenLabs if you've configured it), and the agent's final replies
  are now instructed to stay short and conversational since they're read
  aloud.
# Chat history and memory persistence

SIA archives each session's complete chat transcript and loads the latest messages first, with older messages available through **Load older messages**. Relevant earlier messages and the session's knowledge graph are supplied to the model as recall context. Sessions keep separate histories and facts.

For hosted deployments, set `SIA_DATA_DIR` to a persistent disk mount path, or use a platform-provided `RAILWAY_VOLUME_MOUNT_PATH`. Without a persistent volume, a host may erase chat history and memory when it replaces the app container. Keep `SIA_PASSWORD` enabled on any public deployment because transcripts and memory are private to the authenticated session.

As an alternative to a mounted disk, set `NEON_DATABASE_URL` to a Neon PostgreSQL connection string. SIA stores only the knowledge graph, conversation index, task state, and chat transcripts in the `sia_memory_files` table; device files, uploads, and credentials are excluded. The app restores these files before serving authenticated routes and waits for database writes before completing responses. Neon Free currently has storage and compute limits, so monitor its dashboard if your chat archive grows.

To move an existing account's chat history, download its private backup from **Memory Graph → Download backup**, then run `node scripts/importNeonMemoryBackup.js <backup-file>` with `NEON_DATABASE_URL` set in your local `.env`. The script validates the backup and imports only allowlisted memory records. Treat the backup and database URL as private; neither belongs in Git.

OpenRouter paid inference stays disabled by default (`SIA_FREE_ONLY=true`). If you explicitly opt in with `SIA_FREE_ONLY=false`, configure Neon and `SIA_DAILY_SPEND_LIMIT_USD` (default `$0.25`) for the durable daily ledger. Each paid text request is rate-capped against the remaining allowance; paid image/audio inputs are rejected by this guard. Requests without usage cost are held against the day’s allowance rather than treated as free. This guard covers OpenRouter chat completions, not Runway, ElevenLabs, or other paid services.

## Pair this PC with hosted SIA

When SIA runs on Railway or another host, its server cannot directly control your computer. Pair the PC once from an authenticated SIA session by choosing **Pair this PC** and running the short-lived command from the repository folder on the computer you want to control. The command uses Node's system certificate store so the desktop companion can validate the hosted HTTPS connection on Windows. Keep the one-time token private. The companion connects outbound to SIA and accepts only supported device actions. After this owner-level pairing, other authenticated sessions on the same SIA installation can reuse that connected PC automatically. Close the companion process to disconnect this computer. To reconnect with the saved credential, run `node --use-system-ca desktop-companion/agent.js` from the project folder.

If Ollama is installed on that PC and at least one model is downloaded, hosted SIA can use the paired computer for local text generation and device-agent tool calls after its cloud models fail. For example, install Ollama, run `ollama pull qwen2.5:3b`, then reconnect the desktop companion. SIA prefers `qwen2.5:3b` when it is installed; set `SIA_LOCAL_MODEL` to choose another installed model. This fallback sends text conversation context over the authenticated companion connection to Ollama on the paired PC; image/audio attachments are not sent to this text model. The PC and companion must stay online, and a local model can be slower or less capable than a working hosted model. Ollama inference uses local hardware and does not require OpenRouter credits.
