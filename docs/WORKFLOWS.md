# Everyday workflows

Open **Workflows** beside Previous chats. Results remain in the selected chat.
Report responses can be downloaded as Markdown. Send or clear an existing
chat draft before starting a workflow.

| Workflow | Required input | Result |
| --- | --- | --- |
| Customer follow-up | Exact contact and message | WhatsApp send approval, then companion verification |
| Meeting brief | Topic and notes, optional files | Proposed agenda, decisions, questions and action checklist |
| Document review | Question and document/PDF/image | Source-based findings, uncertainties and next actions |
| Spreadsheet review | Question and CSV/TSV/XLSX | Calculation report, data-quality checks and optional CSV output |
| Shopping comparison | Exact product/condition, market and retailers | Compare matching listings, report price, approve cart addition and inspect cart |

Meeting preparation does not create calendar invitations. Spreadsheet review
does not modify the original workbook. Shopping stops at the cart and does
not authorize checkout or payment. WhatsApp and shopping require a connected,
authorized browser companion and signed-in websites.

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
- These tests use explicitly simulated model and companion responses. They
  do not send real WhatsApp messages, purchase products, or establish model
  answer quality. Live provider and real website checks must be reported
  separately.
