# Verification status

This is an evidence record, not a claim that every possible task works.
Results describe the tested revision and observations, not permanent service availability.

## Verified in this audit

On Railway, a temporary conversation created before revision `67860b3` survived the rollout. The saved message IDs, timestamps, text, title, pin and search result matched. The temporary conversation was then deleted and its removal verified.

Edge's local microphone meter detected a peak of −10 dBFS and stopped. The check measures sound only. Two later generated phrases failed on the hosted Windows transcription route after roughly 35 seconds. After loading the updated desktop companion, the same two phrases transcribed exactly in 3.25 s and 2.24 s. A third generated recording, “Show system information”, reached the paired Windows PC through the live transcription and chat APIs. Its response matched the PC's processor count and memory, and history contained one request and one reply. The test chat was removed. This API check did not use a human speaker or test speaker playback.

Isolated tests reproduced rejection during a short reconnect and a slow-start case where SIA stopped the recognizer before it could finish initializing. The tests now check that expired samples are discarded and that the next recording receives its own transcript. The original live failure did not include enough diagnostics to identify its exact cause.

| Area | Evidence | Limits |
| --- | --- | --- |
| Automated regression suite | All 788 tests passed with no skips or failures. The isolated browser check and all five workflow UI checks passed, including a delayed chat-list response with a WhatsApp follow-up form open | Provider and companion responses were simulated in the browser checks. The microphone audio fixture was synthetic. The live WhatsApp evidence is recorded separately |
| Free Media Studio | Railway on `ed0ddd4` returned a ready task and a 53,987-byte JPEG download for a synthetic teapot prompt. The free service rejected video generation and image editing with `FREE_MEDIA_UNSUPPORTED` | The download had a JPEG signature. This check did not rate visual quality or exercise paid generation |
| Image history and cleanup | Isolated signed-in tests reopened image results through chat, streaming, Council and Device Control. Anonymous downloads failed. Deleting one chat removed its image and preserved another chat's result. A browser test kept a provider error visible after one submission, reopened a valid preview and explained an expired image | Local fixtures supplied these images. Only the result ID persists in history. Free image data expires within 48 hours and can disappear earlier on eviction or restart |
| Live Voice recovery | An isolated browser run timed out waiting for a reply. A repeat run passed with one reply. A separate forced network loss test verified a progress message, one chat submission and recovery by reading the original conversation | The first timeout’s cause is unconfirmed. A missing response alone cannot confirm that the task ran |
| Server indicators | Tests compared the sample and response timestamps from the server despite a clock difference on the laptop. Stale, out-of-order and future readings could not replace a fresh reading | The values describe the SIA server process. The catalog count does not establish availability of each model |
| Save recovery | With transcript uploads temporarily failing, two test chats retained their replies. One streamed response and one JSON response warned of pending saves. Both uploaded once after recovery with matching message IDs and text. Tests also covered damaged chat lists and interrupted transcript lines | These failures were introduced in an isolated Windows server with simulated Neon writes. Recovery requires the local copy to survive until storage is reachable |
| Audio uploads | Nonempty recordings now reach authentication and then the binary audio parser. HTTP tests used WebM, Ogg, MP4 and WAV content types with both provider keys disabled | The tests verify routing and error handling. They do not check cloud provider availability |
| PC dictation | Windows generated “What programs are currently running”. SIA transcribed it exactly through Live Voice, chat dictation and Device Control, with one transcription request and one simulated app lookup per recording. A cold run exceeded the original 30 s browser check. A repeat allowing for the existing speech deadlines measured 27,747 ms for the first transcription and 457 ms and 462 ms with the same process | These measurements cover Windows transcription time on this PC. They exclude recording, network and actions. The first timeout did not establish a cause. The test window changed and the production transcription deadlines stayed the same |
| Microphone controls | The browser test selected a synthetic input, measured its signal, verified zero transcription requests during the check and released the stream. Tests covered steady background sound, two speech segments, input loss, retry, mute during replies and a visible error after listening resumes | The check measures sound levels only. A physical microphone and natural conversation still need separate testing |
| WhatsApp command parsing | With a simulated companion, tests separated multiline messages from names, preserved a second name in the message body and sent the exact requested text to six formatted numbers. Cases included Hindi and Punjabi names and four non-ASCII digit sets | The simulated numbers and contacts do not establish real account availability, pronunciation or delivery |
| Hosted deployment | The latest live `GET /api/health` check returned HTTP 200, `status: healthy`, `persistence: configured`, and `memoryDatabase: connected` | The health endpoint's `revision` field is authoritative for the current deployment; a healthy service can still have individual feature failures |
| Local PC companion | The Windows `desktop-companion/agent.js` process was running, its saved reconnect credential existed, and its established TLS connection matched the live SIA host | This does not prove the PC is connected to a particular chat or that a device action completed |
| Chat timestamps | The live Edge chat showed sender time and reply time beneath messages after a page reload, with the full local date available to assistive technology | This verifies the open Edge session and saved conversation. It does not cover other locales or time-zone changes |
| Screenshot save location | Local Windows capture saved `screenshot-1798087711026.png` in `data/device/screenshots`. Revision `c2f4612` reports the exact returned path in fast-dispatch and agent replies; route and completion tests pass | The live response was not re-run after this deployment |
| Hosted PC speech and chat | Synthesized English sent through the authenticated PC transcription endpoint returned the expected system information request. Its chat response matched local Windows platform, memory and processor readings. Reloading the temporary chat preserved both messages, then the test deleted it | The Windows recognizer and paired desktop were real. This test started with generated audio, bypassing the physical microphone and browser capture |
| Hosted memory | A temporary chat retained its title, pin, message IDs and text across the rollout of `30463a9`. A second streamed reply saved after deployment. The test deleted the temporary conversation | This verified a single deployment with the configured database |
| Council attachments | Live synthetic document question returned the owner and unagreed meeting date correctly and cited the attached filename | Does not establish accuracy on arbitrary documents |
| Council model reporting | Live test at `bccc63e` returned three replies from two reported model identifiers; counts and fallback labels matched | Router identifiers do not prove distinct underlying models |
| Hosted Windows speech on `9a499f9` | The PC reconnected. All three generated phrases were transcribed exactly without a review flag. “Check system status” reached Device Control and the returned processor count and RAM matched the PC. Its temporary chat saved exactly one request and one reply and was removed | Speech was generated in memory and submitted to the transcription API. The physical microphone was tested separately |
| Live free chat on `9a499f9` | A streamed arithmetic check returned 126 for 18 × 7. The response was uncached and saved once. Its temporary chat was removed | One live response does not verify every model or future quota |
| Meeting brief and document review on `9a499f9` | Synthetic notes retained the assigned stock check and unknown date. A separate uploaded test document identified the final batch over a superseded draft and left the shipment date undecided | No calendar invitation was sent. Both reports were saved once before test cleanup |
| Spreadsheet report | Live synthetic CSV calculations included 2 × 125 + 1 × 75 = INR 325. On `9a499f9`, a second CSV returned 3 × 143 + 2 × 87 = INR 603 and explicitly excluded a row with a missing quantity | No workbook editing was tested |
| Incomplete model output | Targeted provider tests rejected output-limit, filtered and failed replies, including incomplete tool calls; streamed failures emitted no done result | Controlled failures, not forced production outages |
| Failed-reply history | Local authenticated HTTP test reloaded the interruption notice without saving partial answer tokens | No production failure was deliberately induced |
| Five workflow forms | Customer follow-up, meeting brief, document review, spreadsheet review and shopping comparison passed in the latest isolated browser replay | Inference, contact lookup, messaging and store responses are simulated. See WORKFLOWS.md |
| WhatsApp recipients and receipts | In signed-in Edge, SIA Companion 1.5.11 verified two distinct saved chats by full number in the existing tab. The second contact card had an extra line above the name. A saved-name search also selected the intended conversation. For one authorized test, SIA confirmed sending, WhatsApp showed Delivered and the local receipt check went from zero exact matches among 15 outgoing messages to one match among 16 | No message went to the second person. The test covered English WhatsApp Web on this PC. A receipt does not establish that someone read the message. An unsuccessful directory lookup may still require loading a direct link in the existing tab |
| WhatsApp simulations | The Edge and Firefox companion scripts each routed the same 100 synthetic numbers through the contact check, simulated send and receipt check. Half had saved names and half had number titles. Additional fixtures cover duplicate names, groups, stale links, changed drafts, pending sends and failed receipts | The simulated sends used local fixtures without an external connection |
| Customer follow-up | A read-only check of WhatsApp Web verified that the self-chat title included a country code and “(You)”. Simulations covered exact phone matches, name and number separation, mismatched titles, changing drafts and repeated submission IDs | No live message sent. Duplicate submission IDs are checked per session in the same server process for ten minutes |
| Locked files | A Windows archive test encountered EPERM on replacement of the generated Markdown summary. A regression test held that file locked, verified a single saved message, and checked regeneration on the next turn | The Markdown preview can be stale during a lock. Persistent failures saving authoritative data remain errors |
| Shopping and cart | The browser test chose INR 2,499 with free delivery over INR 2,999. It ignored a bank offer, a savings amount and the MRP, showed the store and price for approval, clicked once and read the resulting cart item and quantity. Tests also cover duplicate listings, partial domain matches, model numbers confused with discounts, delivery dates, out-of-stock rows and inconsistent quantities | The store ran locally. The model, extension transport and navigation were simulated. No real cart, purchase or payment was involved |
| Windows comparison on `30463a9` | A live chat returned two windows across two process names and zero minimized windows. The exact titles, processes, IDs and minimized states matched Windows. Readings immediately before and after the query were stable. The chat reloaded with both messages and was deleted | A point-in-time check on one PC. This comparison used main windows and does not cover multiple windows belonging to a single process |
| Desktop windows | A live Device Control check matched four window titles, process IDs and minimized states. In a later check Windows reported five processes with main window titles, three hidden by the desktop manager. SIA listed the other two. The last row included an extra greeting, now covered by exact row tests | Counts are snapshots. Processes without an open desktop window are excluded. One process can have multiple windows. No screenshot was sent to a model for this comparison |
| PC information | The paired PC supplied device configuration details to the hosted service. The observed values were compared with local system readings | This verifies the tested PC only |
| WhatsApp cancellation in Edge | A signed-in lookup reached the approval prompt with the expected contact and exact message. Denying the request produced a cancellation response | No message was sent in the cancellation check. Signed-out and missing-tab cases use simulated browser states |
| Unsaved WhatsApp business account | SIA Companion 1.5.11 in Edge found the published Air India account by full number. Its profile offered Add. The approved test produced one outgoing “Hi”, the WhatsApp Read indicator and an automated response | One English-language business chat. The receipt does not establish that a human read the message or that every number is reachable |
| Reconnection | Edge loaded SIA Companion 1.5.12 and Device Control reported the browser and PC connected. Simulations cover simultaneous wake-ups, late sockets, sleeping tabs and recovery in Edge and Firefox | No outbound message was repeated after the update. Firefox has only been tested in simulation |
| Chat switching | The isolated browser reproduced an unsent draft disappearing. With the fix, two chat drafts stayed separate and removing the active chat through a separate request simulating another tab cleared the stale view and restored the other draft | Only plain text drafts survive a chat switch in this tab. Signing out, reloading or closing the tab clears them. Sent history is stored separately |

## Pending live verification

- **Browser and desktop actions** still need testing on other PCs and browsers.
  A connected companion in one session does not verify another session.
- **WhatsApp** still needs live checks for unsaved personal numbers, other browsers,
  languages and a signed-out session. Use a read-only lookup first. Do not
  repeat the verified message or an earlier uncertain send.
- **Shopping:** compare current matching listings, show price conditions, obtain
  cart approval, and inspect the exact cart item. Do not order or pay.
- **Voice** still needs a physical microphone test with the user's voice,
  natural pauses, room noise and speaker playback. The isolated synthetic audio
  replay passed and preserved two speech segments (910 ms and 710 ms), but it
  does not verify physical microphone transcription or task completion. Windows
  dictation is opt-in, English only and requires a connected PC with a speech
  recognizer.
- **Second-PC setup, Android, video generation, media editing and other integrations**
  still need separate end-to-end live verification.

## Efficient continuation

1. Resume from the pending live checks above; do not rerun the whole audit merely
   because the conversation resumes.
2. After a change, run tests covering its behavior and affected boundaries.
   Repeat the broad suite only for broader changes or unresolved regressions.
3. Use isolated fixtures for failures and external side effects. Label simulated
   evidence clearly. Use live inference only when it answers a remaining question.
4. Record the revision, observed result and remaining limitation. Never replace
   missing evidence with a success claim.

The application cannot promise every imaginable PC task, uninterrupted free
provider access, or unlimited ChatGPT usage. Available tools, authentication,
permissions, provider quotas and verifiable results constrain each request.
