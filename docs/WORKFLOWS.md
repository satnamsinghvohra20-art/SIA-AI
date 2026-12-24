# Everyday workflows

Open **Workflows** beside Previous chats. Results remain in the selected chat.
Report responses can be downloaded as Markdown. Send or clear an existing
chat draft before starting a workflow.

| Workflow | Required input | Result |
| --- | --- | --- |
| Customer follow-up | Exact contact and message | Send WhatsApp submits once and the companion checks the recipient and outgoing message |
| Meeting brief | Topic and notes, optional files | Proposed agenda, decisions, questions and action checklist |
| Document review | Question and document/PDF/image | Source-based findings, uncertainties and next actions |
| Spreadsheet review | Question and CSV/TSV/XLSX | Calculation report, data-quality checks and optional CSV output |
| Shopping comparison | Exact product/condition, market and retailers | Compare matching listings, report price, approve cart addition and inspect cart |

Meeting preparation does not create calendar invitations. Spreadsheet review
does not modify the original workbook. Shopping stops at the cart and does
not authorize checkout or payment. WhatsApp and shopping require a connected,
authorized browser companion and signed-in websites.

Customer follow-up shows the destination as you type. Ten-digit Indian
mobile numbers starting with 6–9 use +91 in Customer follow-up, chat, dictation,
Live Voice, and Device Control. Include the country code for other numbers.
**Send WhatsApp** is the final send action.
Chat, dictation, Live Voice and Device Control also send a clear instruction
directly after checking the recipient and text. For example, say
“Send a WhatsApp to Alex saying I am on my way.” A missing or ambiguous
contact stops the send. Edits, model-generated actions and requests that
explicitly ask for review do not inherit this permission. A duplicate request
ID is blocked for ten minutes in the running server. Clients without an ID
get a 30-second check for the same recipient and text in that session.
If SIA cannot verify the result, check WhatsApp before submitting again.

Use SIA Companion 1.4.8 or later for cart pages that display a title,
price and quantity in separate elements. The comparison uses visible
matching offers. When all delivery fees are unknown, only item prices
are compared. When just some fees are missing, SIA pauses the comparison.
Review the item, store and price before approving. If the cart cannot
be verified, inspect it directly before trying again to avoid a duplicate.

Council and Super-Blend retain validated attachments for both specialist
responses and final synthesis. Images use the provider's image fallback
routes when a requested model cannot process them. Actual model availability,
file interpretation and provider quotas still affect results.

## Verification

- `node --test tests/workflows.test.js tests/workflowsHttp.test.js tests/consensusEngine.test.js`
  checks input validation, real local HTTP routes, source transfer, approval,
  duplicate-send prevention, cart verification and saved history.
- `npm run smoke:workflows` exercises all five forms in isolated Chrome,
  including uploads, Council documents, approvals and small-screen bounds.
- The shopping smoke test runs the companion page script in a local
  storefront. It checks the price in the approval prompt, a single click
  and the resulting cart row. It simulates navigation, extension transport
  and model replies. Messaging uses a simulated companion. Tests never
  send real WhatsApp messages or purchase products.
