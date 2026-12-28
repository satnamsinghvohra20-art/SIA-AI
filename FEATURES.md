# Sia — Feature Backlog

Organized by priority tier, then category. This is a working backlog, not a
promise that all of it ships — pull from the top first. Items are kept
distinct on purpose; nothing here is the same idea reworded to pad the count.

A note on scope: earlier in this conversation "1000+ features" was asked
for. A genuinely distinct, non-repeated list for a project this size tops
out well under that — padding past this point would mean listing the same
handful of ideas with different wording, which wastes your time when you're
trying to launch. What's below is real and prioritized; use it as-is.

---

## Tier 0 — Fix before you show this to anyone else (launch blockers)

**Shipped:**
- [x] Automatic routing compiles category keyword matchers once at startup
      instead of rebuilding every regular expression for every incoming chat.
      A local warmed benchmark on seven common prompts measured 21,000
      classifications at a 2.46 s median before and 0.184 s after this change;
      model/provider latency is not included.
- [x] Device-task storage periodically removes completed or abandoned
      confirmation records older than one hour, including when no new task is
      submitted, so their retained tool transcripts do not live forever.
- [x] **Per-user/session state** — `data/sessions/<id>/` isolates each
      browser's chat/task history via a signed `sia_session` cookie.
      Verified: two separate cookie jars produce completely separate
      histories, and a forged/malformed session cookie is rejected and
      replaced rather than crashing or reaching the filesystem unsafely.
- [x] **Auth** — private `/api/*` routes require a signed `sia_auth` cookie;
      documented public health/catalog/config routes are intentionally open,
      and `/api/voice-command` separately checks `X-Sia-Password`.
      Production startup requires `SIA_PASSWORD`.
- [x] **Production HTTPS** — the Railway deployment responds over HTTPS;
      the live session cookie is `Secure`, `HttpOnly`, and `SameSite=Lax`.
- [x] **Rate limiting** — `/api/chat` capped at 60 req/15min, `/api/login`
      at 10 failed attempts/15min. The login limiter uses a Neon-backed,
      shared counter when a database URL is configured (with a keyed hash of
      the client key); without Neon, it uses the process-local store.
- [x] **API key never reaches the client** — confirmed, still true.
- [x] **`/api/brain` scoped to the caller's own session** — no longer a
      global "see everyone's history" endpoint; still worth removing or
      hiding behind an admin-only check before a public launch.
- [x] **`.gitignore` added** — covers `.env`, `data/`, `node_modules/`.
- [x] **Runtime memory excluded from Git** — session files are local-only;
      per-user chat history and knowledge files are not repository content.
- [x] **Risky device actions require approval** — destructive file actions,
      command execution, calls, and messages pause before execution; fast-path
      dispatch cannot bypass that approval step.
- [x] **Device file sandbox** — file actions stay under `SIA_DEVICE_ROOT`,
      including symlink-resolved path checks.
- [x] **Session-scoped response cache** — cached answers never cross browser
      sessions.
- [x] **Live-query cache bypass** — prompts about current or changing
      information (such as prices, messages, reminders, and device actions)
      skip semantic answer caching; stable facts can still use the cache.
- [x] **Iteration-limit accuracy** — the agent reports an incomplete task
      when it reaches its step cap instead of claiming success.
- [x] **Error messages sanitized for the client** — `/api/chat` no longer
      forwards raw OpenRouter error text (which can include account/billing
      details) to the browser; full detail still goes to server logs.

**Still open:**
- [ ] **Real accounts** — current auth is one shared password for everyone,
      not per-person logins. Fine for you + a small trusted team, not for
      public signup — that's real user accounts (Tier 2+ work).
- [x] **Shared rate limits** — login, chat, device, and media request counters
      use HMAC-keyed Neon storage across instances when Neon and a server secret
      are configured; local development falls back to process memory.

## Tier 1 — Needed for a real launch (not just a demo)

### Reliability
- [x] Device Control agent tasks requested by the panel return a session-bound
      task id immediately; the panel polls uncached snapshots, shows completed
      steps, and retries temporary status failures without repeating actions.
- [x] Concurrent OpenRouter account-tier checks are coalesced into one
      refresh. In default free-only mode, stale tier metadata refreshes in the
      background so it does not delay chat; explicit paid mode waits for fresh
      status before continuing.
- [x] Retry with backoff on transient OpenRouter errors (5xx, timeouts)
- [x] Automatic model failover when a primary route is down or rate-limited;
      mocked provider tests verify both streamed and non-streamed requests.
- [x] Paired-PC Ollama fallback for text-only chat and device-agent tool calls
      after cloud inference fails; requires Ollama with an installed model on
      the paired PC. Local model execution is covered by mocked tests.
- [x] Manual model selection stays exact and returns an error instead of
      silently switching models or answering through the offline fallback.
- [x] Request timeout for OpenRouter calls
- [x] Health check endpoint (`/api/health`) for uptime monitoring
- [x] Server operational and lifecycle events use the allowlisted structured logger; the standalone local task loop keeps its human-readable command output.
- [x] Privacy-safe HTTP request log lines include a generated request ID, route, status, and duration.
- [x] Model completion events cover standard, streaming, tool, device-agent, and multi-model consensus requests with the same request ID, category, model, outcome, duration, and provider-reported usage when available. Media/voice provider events and conversion of remaining logs are still open.
- [x] Device-agent action logs use an allowlist and omit task text, tool arguments, and raw error details; other application logs still need conversion.

### Cost control
- [x] Token and reported-cost totals for streamed, standard, and tool calls; shown in the signed-in model view and scoped to the current server process lifetime.
- [x] Free-only OpenRouter mode is the default; paid model overrides are blocked unless `SIA_FREE_ONLY=false` is explicitly set. The model view reports the effective mode.
- [x] Global daily OpenRouter spend cap for paid text/tool calls, enforced with a durable Neon reservation and provider rate ceilings; requests with missing cost reporting remain reserved for the day. Paid media/TTS providers are excluded.
- [ ] Per-user or monthly spend cap
- [ ] Cost estimate shown before sending a request that'll route to an expensive model
- [ ] Usage dashboard (spend by category, by model, by day)

### Core UX
- [x] Streaming responses
- [x] Safe Markdown rendering in the chat bubble, including fenced code blocks
- [x] Copy-to-clipboard button on restored and streamed responses; reports copy success or failure.
- [x] Currency-aware lowest-price cart flow — compares exact visible variants,
      includes explicitly shown delivery charges, preserves supported currency
      codes, and refuses to rank mixed currencies without verified conversion.
      The opened product URL and selected store must also match the cheapest
      visible listing before SIA can report it and click Add to Cart. Clearly
      labeled current sale prices take precedence over MRP; ambiguous multiple
      prices are excluded from the comparison.
- [x] Edit-and-resend a recent user message — replaces the selected prompt in
      the saved transcript and removes its stale replies before rerunning;
      older archived messages stay read-only.
- [x] Stop/cancel button for an in-flight request
- [x] Mobile-responsive layout check — catalog and memory dialogs have a shared overlay, small-screen layouts, a horizontally scrollable feature bar, and a compact composer; automated checks cover the critical selectors, but device-by-device visual QA remains useful.

### Data safety
- [x] Input length limit across streaming, consensus, and legacy chat routes
- [x] Escape untrusted model, catalog, and chat content before HTML rendering
- [x] Downloadable, session-private backup of long-term knowledge, all chat
      transcripts, and each conversation's brain state.
- [x] Privacy-safe logging for voice transcripts and device-command text;
      API error logs keep request IDs and error codes without raw exception text,
      and provider response bodies are excluded from model-health telemetry.

---

## Tier 2 — High-value additions

### Routing intelligence
- [ ] Confidence score shown alongside the routing decision, not just the category
- [ ] User can thumbs-down a routing decision → feeds back into classifier tuning
- [ ] A/B test two models for the same category, track which performs better
- [ ] Per-user routing preference overrides ("always use Claude for coding")
- [x] Multi-model consensus mode: send the request to configured specialists in parallel, show their perspectives, and synthesize successful answers. Provider failures can reduce the number of perspectives; covered by `tests/consensusEngine.test.js`.
- [ ] Cascade mode: try a cheap model first, escalate to an expensive one only if the answer looks weak
- [ ] Category confidence threshold — below X%, ask the user to confirm the category instead of guessing

### Memory (building on brainStore)
- [x] Multiple titled conversations with separate history and session-private recall
- [x] Open Memory Graph to inspect the active chat's `To do`, `To ask`, and `Never do` preferences. SIA merges defaults into older chats and supplies them to chat, device, Council and local reply models. Direct commands use their own permission and verification checks. Preferences guide the models and do not grant extra access.
- [x] Reopening a chat during a device action shows a progress notice and retrieves the result or next approval without repeating the action. While the server is processing a request, that chat waits before accepting another one. Other chats remain available. Saved messages survive a restart when storage is persistent. Unfinished device actions and approvals are held in the running server process only.
- [x] If the connection drops after you approve or deny an action, Chat, Live Voice and Device Control check the original task in that chat. SIA never resubmits the decision automatically. A later step needs its own approval. If the task record has expired or the server restarted, check the device before retrying.
- [x] Search past conversations/tasks — session-private full-transcript search is available from Previous chats.
- [ ] Pin/star important decisions in `decisions_log`
- [ ] Export a task's full history (plan + decisions + summary) as a shareable doc
- [ ] Configurable `RECENT_MESSAGE_LIMIT` per conversation (long research threads may want more raw context)
- [x] Manual "forget chat context" — clears the selected conversation's summary, recent context, and older transcript recall while retaining its visible transcript, long-term facts, and current task.
- [x] Bounded memory prompts — long-term knowledge sent to chat and extraction models is capped, and conversation text is encoded as untrusted JSON so memory growth doesn't expand every prompt without limit.

### File & media handling
- [x] Image upload for the vision category (10 MB limit; MIME and data validation)
- [x] PDF upload → long_context category (text extraction; scanned PDFs still need OCR)
- [x] CSV/TSV upload → data category, including quoted commas, escaped quotes,
      embedded line breaks, and bounded Markdown previews.
- [x] Excel workbook (`.xlsx`) upload → data category, with multiple-sheet
      extraction and bounded rows, columns, text, and archive decompression.
      Legacy `.xls` files are not supported.
- [x] Voice input (Sia Live accepts direct speech without a wake word while open and pauses capture during replies; browser recording transcription uses ElevenLabs with an OpenRouter fallback. A live microphone and device-specific recognition test is still pending.)
- [x] Chat and Device Control show a Cancel button while waiting for mic access, recording or transcribing. Closing Device Control, changing chats, or starting another task discards the earlier recording and cancels transcription. Silent, failed and time-limited recordings do not start device actions.
- [x] Live Voice records the lead-in while listening so speech onset is retained. Silent recordings stay in the browser and are recycled after fifteen seconds. Simulated audio verifies the start, pause and end of a request. Existing text drafts and attachments are kept for review before a recorded task is submitted.
- [x] Generated file download — assistant responses save as Markdown and fenced
      code saves in a language-appropriate file extension.

### Admin & ops
- [ ] Admin panel to edit `MODEL_REGISTRY` without redeploying
- [x] Live model availability check — the signed-in AI usage view checks cached
      OpenRouter catalog IDs, warns about missing paid/free routes, and reports
      unknown when the public catalog cannot be reached. This confirms listing,
      not successful inference; automatic provider fallbacks still apply.
- [ ] Category keyword editor in the UI (no more hand-editing `classifier.js`)
- [ ] Audit log of who changed routing config and when

---

## Tier 3 — Differentiators (worth doing once core is solid)

- [ ] Team/workspace mode — shared brain across a small team, not per-user isolated
- [ ] Slack/Discord bot front-end using the same router
- [ ] Browser extension — right-click "ask Sia" on any selected text
- [ ] API access for developers to hit Sia's router directly (you become the OpenRouter-of-OpenRouter)
- [ ] Scheduled/recurring loop tasks (cron-triggered `loop.js` runs — e.g. "summarize my inbox every morning")
- [ ] Plugin system — let a category call an external tool (web search, calculator, code execution) before or after the model call
- [ ] Custom category builder — non-technical users define a new category + its ideal model from the UI
- [ ] Cost-vs-quality slider — user picks "cheapest acceptable" vs "best possible" per request
- [ ] Model leaderboard — real usage data on which model actually performs best per category for *your* users, not just vendor claims

---

## Explicitly out of scope for now (don't build these yet)

- Fine-tuning your own models — defeats the point of a routing layer
- Building your own model — same reason
- Full enterprise SSO/SAML — premature before you have paying teams

---

## How to use this file

Work top to bottom by tier. Tier 0 isn't optional if anyone besides you will
ever use this — skipping it is how side projects end up with a leaked API
key or a surprise five-figure OpenRouter bill. Everything below Tier 1 is
genuinely optional and should be driven by what your actual users ask for,
not by working through this list for its own sake.
