# Verification status

This is an evidence record, not a claim that every possible task works.
Results describe the tested revision and observations, not permanent service availability.

## Verified in this audit

| Area | Evidence | Limits |
| --- | --- | --- |
| Automated regression suite | 674 tests passed after the audio upload and paired-PC dictation fixes. Browser smoke passed chat history, deletion, task recovery, media routing and voice pause/resume | Many provider and companion responses are simulated. The microphone test used synthetic input |
| Audio uploads | Nonempty recordings now reach authentication and then the binary audio parser. HTTP tests used WebM, Ogg, MP4 and WAV content types with both provider keys disabled | The tests verify routing and error handling. They do not check cloud provider availability |
| PC dictation | Isolated Chrome and Edge runs passed Live Voice, chat and Device Control using synthesized English, browser recording and the Windows speech recognizer. Each recording triggered one lookup. A separate test checked that uncertain transcripts stayed pending | Simulated microphone input and window list. This checks one voice and phrase, without testing room noise or personal names |
| Hosted deployment | Public health returned HTTP 200 and revision `f5aceb43486d2998962044a2c9b3cf13ea1023ca` before the screen reader changes | Liveness does not prove every feature works |
| Hosted memory | Health reported the memory database connected; authenticated create/list/history/delete round trip passed using a temporary empty chat | This live round trip did not test recovery after a hosting restart; restart persistence has automated coverage |
| Council attachments | Live synthetic document question returned the owner and unagreed meeting date correctly and cited the attached filename | Does not establish accuracy on arbitrary documents |
| Council model reporting | Live test at `bccc63e` returned three replies from two reported model identifiers; counts and fallback labels matched | Router identifiers do not prove distinct underlying models |
| Meeting brief | Live synthetic notes produced a brief with unknown meeting date retained | No calendar invitation was sent |
| Spreadsheet report | Live synthetic CSV calculation returned 2 × 125 + 1 × 75 = INR 325 | No workbook editing was tested |
| Incomplete model output | Targeted provider tests rejected output-limit, filtered and failed replies, including incomplete tool calls; streamed failures emitted no done result | Controlled failures, not forced production outages |
| Failed-reply history | Local authenticated HTTP test reloaded the interruption notice without saving partial answer tokens | No production failure was deliberately induced |
| Five workflow forms | Isolated Chrome smoke passed uploads, source requirements, approval flows, saved history and mobile bounds | Simulated inference and browser actions; see WORKFLOWS.md |
| Desktop windows | The desktop companion reconnected with its saved credential. Live Device Control matched the local query on four window titles, process IDs and minimized states. Live chat returned the same answer. The updated screen reader also matched all titles and marked three minimized windows locally | Counts are snapshots and omit background processes. The voice endpoint was checked with transcribed text and a simulated companion. No screenshot was sent to a model for this comparison |
| PC information | The paired PC supplied device configuration details to the hosted service. The observed values were compared with local system readings | This verifies the tested PC only |
| WhatsApp in Edge | A signed-in lookup reached the approval prompt with the expected contact and exact message. Denying the request produced a cancellation response | No live send was attempted during this check. Signed-out, missing-tab, tab reuse and clarification cases use simulated browser states |

## Pending live verification

- **Browser and desktop actions** still need testing on other PCs and browsers.
  A connected companion in one session does not verify another session.
- **WhatsApp** needs fresh authorization for a separate real send and verification
  of its outgoing message. Do not repeat a previously sent test.
- **Shopping:** compare current matching listings, show price conditions, obtain
  cart approval, and inspect the exact cart item. Do not order or pay.
- **Voice** still needs a physical microphone test with the user's voice,
  natural pauses, room noise and speaker playback. Windows dictation is
  opt-in, English only and requires a connected PC with a speech recognizer.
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
