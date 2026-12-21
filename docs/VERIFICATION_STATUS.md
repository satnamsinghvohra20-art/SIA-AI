# Verification status

This is an evidence record, not a claim that every possible task works.
Results describe the tested revision and observations, not permanent service availability.

## Verified in this audit

| Area | Evidence | Limits |
| --- | --- | --- |
| Automated regression suite | 659 tests passed for the changes in `6a73c01`; the HTTP interruption-history test also passed independently | Many provider and companion responses are simulated |
| Hosted deployment | Public health returned HTTP 200 and revision `6a73c019c0150969075f1585f23337006a3f7a2a` | Liveness does not prove every feature works |
| Hosted memory | Health reported the memory database connected; authenticated create/list/history/delete round trip passed using a temporary empty chat | This live round trip did not test recovery after a hosting restart; restart persistence has automated coverage |
| Council attachments | Live synthetic document question returned the owner and unagreed meeting date correctly and cited the attached filename | Does not establish accuracy on arbitrary documents |
| Council model reporting | Live test at `bccc63e` returned three replies from two reported model identifiers; counts and fallback labels matched | Router identifiers do not prove distinct underlying models |
| Meeting brief | Live synthetic notes produced a brief with unknown meeting date retained | No calendar invitation was sent |
| Spreadsheet report | Live synthetic CSV calculation returned 2 × 125 + 1 × 75 = INR 325 | No workbook editing was tested |
| Incomplete model output | Targeted provider tests rejected output-limit, filtered and failed replies, including incomplete tool calls; streamed failures emitted no done result | Controlled failures, not forced production outages |
| Failed-reply history | Local authenticated HTTP test reloaded the interruption notice without saving partial answer tokens | No production failure was deliberately induced |
| Five workflow forms | Isolated Chrome smoke passed uploads, source requirements, approval flows, saved history and mobile bounds | Simulated inference and browser actions; see WORKFLOWS.md |

## Pending live verification

- **Browser companion and real websites:** the separate API test session reported
  disconnected. Browser pairing is session-scoped; this does not establish the
  state of the user's existing Edge tab. The UI inspection was blocked because
  that Edge window was minimized.
- **Desktop actions:** the hosted status endpoint reported a connected desktop
  companion. This is connection evidence only, not proof of action execution.
- **WhatsApp:** verify recipient resolution, exact message, approval and sent
  evidence on the real signed-in site. Do not send an unspecified test message.
- **Shopping:** compare current matching listings, show price conditions, obtain
  cart approval, and inspect the exact cart item. Do not order or pay.
- **Voice:** microphone capture, full utterance recognition, silence stopping,
  output echo suppression and a spoken task still need physical-device testing.
  Synthetic audio and mocked browser tests do not prove the user's microphone.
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
