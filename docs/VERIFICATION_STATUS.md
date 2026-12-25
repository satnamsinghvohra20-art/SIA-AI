# Verification status

This is an evidence record, not a claim that every possible task works.
Results describe the tested revision and observations, not permanent service availability.

## Verified in this audit

| Area | Evidence | Limits |
| --- | --- | --- |
| Automated regression suite | All 764 tests passed with no skips or failures. The isolated browser check and all five workflow UI checks passed, including a delayed chat-list response with a WhatsApp follow-up form open | Provider and companion responses were simulated in the browser checks. The microphone audio fixture was synthetic. The live WhatsApp evidence is recorded separately |
| Save recovery | With transcript uploads temporarily failing, two test chats retained their replies. One streamed response and one JSON response warned of pending saves. Both uploaded once after recovery with matching message IDs and text. Tests also covered damaged chat lists and interrupted transcript lines | These failures were introduced in an isolated Windows server with simulated Neon writes. Recovery requires the local copy to survive until storage is reachable |
| Audio uploads | Nonempty recordings now reach authentication and then the binary audio parser. HTTP tests used WebM, Ogg, MP4 and WAV content types with both provider keys disabled | The tests verify routing and error handling. They do not check cloud provider availability |
| PC dictation | Windows generated “What programs are currently running”. SIA transcribed it exactly through Live Voice, chat dictation and Device Control, with one transcription request and one simulated app lookup per recording. In a single run the first transcription took 19,337 ms starting from a stopped helper. The next two took 555 ms and 488 ms with the same process | This measures Windows transcription time for the synthetic fixture on this PC. It excludes recording, network and actions. Actual times can vary |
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
| Meeting brief | Live synthetic notes produced a brief with unknown meeting date retained | No calendar invitation was sent |
| Spreadsheet report | Live synthetic CSV calculation returned 2 × 125 + 1 × 75 = INR 325 | No workbook editing was tested |
| Incomplete model output | Targeted provider tests rejected output-limit, filtered and failed replies, including incomplete tool calls; streamed failures emitted no done result | Controlled failures, not forced production outages |
| Failed-reply history | Local authenticated HTTP test reloaded the interruption notice without saving partial answer tokens | No production failure was deliberately induced |
| Five workflow forms | Customer follow-up, meeting brief, document review, spreadsheet review and shopping comparison passed in the latest isolated browser replay | Inference, contact lookup, messaging and store responses are simulated. See WORKFLOWS.md |
| WhatsApp recipients and receipts | In signed-in Edge, SIA Companion 1.5.11 verified two distinct saved chats by full number in the existing tab. The second contact card had an extra line above the name. A saved-name search also selected the intended conversation. For one authorized test, SIA confirmed sending, WhatsApp showed Delivered and the local receipt check went from zero exact matches among 15 outgoing messages to one match among 16 | No message went to the second person. The test covered English WhatsApp Web on this PC. A receipt does not establish that someone read the message. An unsuccessful directory lookup may still require loading a direct link in the existing tab |
| WhatsApp simulations | The Edge and Firefox companion scripts each routed the same 100 synthetic numbers through the contact check, simulated send and receipt check. Half had saved names and half had number titles. Additional fixtures cover duplicate names, groups, stale links, changed drafts, pending sends and failed receipts | The simulated sends used local fixtures without an external connection |
| Customer follow-up | A read-only check of WhatsApp Web verified that the self-chat title included a country code and “(You)”. Simulations covered exact phone matches, name and number separation, mismatched titles, changing drafts and repeated submission IDs | No live message sent. Duplicate submission IDs are checked per session in the same server process for ten minutes |
| Locked files | A Windows archive test encountered EPERM on replacement of the generated Markdown summary. A regression test held that file locked, verified a single saved message, and checked regeneration on the next turn | The Markdown preview can be stale during a lock. Persistent failures saving authoritative data remain errors |
| Shopping and cart | The companion page script read two test offers, showed the selected price and store for approval, clicked once and read the item and quantity together on the resulting cart page. HTTP tests verified the comparison survived a chat reload. Negative cases covered wrong stores, accessories, inconsistent quantities, unverified model claims, mixed currencies and changed prices | The store ran locally. The model, extension transport and navigation were simulated. No real account, purchase or payment was involved |
| Windows comparison on `30463a9` | A live chat returned two windows across two process names and zero minimized windows. The exact titles, processes, IDs and minimized states matched Windows. Readings immediately before and after the query were stable. The chat reloaded with both messages and was deleted | A point-in-time check on one PC. This comparison used main windows and does not cover multiple windows belonging to a single process |
| Desktop windows | A live Device Control check matched four window titles, process IDs and minimized states. In a later check Windows reported five processes with main window titles, three hidden by the desktop manager. SIA listed the other two. The last row included an extra greeting, now covered by exact row tests | Counts are snapshots. Processes without an open desktop window are excluded. One process can have multiple windows. No screenshot was sent to a model for this comparison |
| PC information | The paired PC supplied device configuration details to the hosted service. The observed values were compared with local system readings | This verifies the tested PC only |
| WhatsApp in Edge | A signed-in lookup reached the approval prompt with the expected contact and exact message. Denying the request produced a cancellation response | No live send was attempted during this check. Signed-out, missing-tab, tab reuse and clarification cases use simulated browser states |

## Pending live verification

- **Browser and desktop actions** still need testing on other PCs and browsers.
  A connected companion in one session does not verify another session.
- **WhatsApp** still needs live checks for unsaved numbers, other browsers,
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
- **Second-PC setup, Android, media generation/editing and other integrations:**
  this audit does not establish end-to-end live operation for these capabilities.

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
