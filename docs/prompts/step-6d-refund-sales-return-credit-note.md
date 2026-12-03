# Task: Step 6d – Refund → Sales Return + Credit Note in Zoho

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse the refund flow, ZohoClient, zoho_documents, the job runner and email threading, don't print whole files, keep the final summary short.

## Flow
The refund approval rules stay as today (Manager approves, Admin may approve their own). When an approved refund is **initiated** with Razorpay, queue the jobs:
1. CREATE_SALES_RETURN (only if create_sales_return_on_refund is ON for that OEM + stage): create a Zoho sales return against the tax invoice for the refunded amount. If Zoho refuses it for this item type (e.g. a service), mark the step SKIPPED with the reason and continue. Don't fail the refund.
2. CREATE_CREDIT_NOTE: a Zoho credit note against the tax invoice, with the same lines and tax split for the refunded amount (partial supported), date = refund initiation date (IST), reference = refund public_id. Save it in zoho_documents (parent = the invoice, linked to the sales return if one was created).
3. RECORD_CREDIT_NOTE_REFUND: once the Razorpay refund is PROCESSED, record the refund on the credit note in Zoho (amount, date, mode, reference = Razorpay refund ID). Save it as CREDIT_NOTE_REFUND.
4. SAVE_CREDIT_NOTE_PDF, then SEND_REFUND_EMAIL: the refund email (existing template) with the credit note PDF attached, in the booking's thread.
- Refund FAILED at Razorpay: don't record the credit note refund. Flag it "Credit note without completed refund" for the accounts team.
- Idempotency by reference_number, as in the earlier steps.
- Batch payments: a refund is per allocation, so documents are created against that booking's invoice only.

## UI
- The document chain on Booking Detail adds Sales Return → Credit Note → Refund entry (numbers, PDFs).
- The Refunds screen shows the sales return and credit note numbers with PDF links.
- The dealer portal's Refunds list shows the credit note PDF.

## Tests
A full refund creates the sales return + credit note for the full amount. A partial refund creates them for the partial amount. With the setting OFF, only a credit note is created. A sales return refused by Zoho is skipped and the credit note is still created. The refund entry is recorded only after PROCESSED. The email has the credit note PDF. Retries don't duplicate.

## Done when
An approved refund in mock mode (and in ZOHO_MODE=test) produces the sales return and credit note in Zoho, records the refund, and emails the credit note. Update CLAUDE.md. Finish with a SHORT summary.
