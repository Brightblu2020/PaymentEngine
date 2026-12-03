# Task: Step 6b – Zoho Quote created with every payment request

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse ZohoClient, zoho_documents, the job runner and email threading from Step 6a, don't print whole files, keep the final summary short.

## Flow
When a payment request is created (Survey or Installation Kit, interlock unchanged):
1. In one DB transaction: create the payment_request (status CREATED), and queue the job CREATE_QUOTE_AND_LINK.
2. Job:
   a. Create the Zoho Estimate (Quote) for the dealer's zoho_contact_id. Line item = the stage's Zoho item, quantity 1, rate from the request (GST mode/rate saved on the request; for GST-inclusive use Zoho's tax-inclusive setting on the estimate). reference_number = request public_id. Notes: OEM name, OEM booking ID, stage, charger SKU (kit). Expiry date from quote_validity_days (none if empty). Place of supply = dealer state.
   b. Check that Zoho's total equals our total (to the paisa). If it differs, stop, mark the request FAILED_QUOTE and alert. Never send a link with a different amount.
   c. Create the Razorpay payment link (no expiry) with the same amount and reference, with notes holding the quote number.
   d. Download the quote PDF to storage, and save the QUOTE in zoho_documents.
   e. Send one email from accounts.receivable@ in the booking's thread: quote PDF attached + payment link. Mark the estimate as sent in Zoho.
   f. Set the request to SENT.
3. Idempotency: before creating, look up an existing estimate by reference_number, so a retried job never creates two quotes. If the Razorpay link fails after the quote exists, retry only the link.
4. Failure UI: the booking shows "Quote failed" or "Link failed" with Retry (Admin, Manager, Ops), plus the reason.

## Cancel and resend
- Cancel request → cancel the Razorpay link and mark the Zoho estimate declined. Cancellation email as today (same thread).
- Resend → same quote PDF and link, as a reply in the thread.
- Batch payments: dealers pay the quoted requests. Nothing changes here.

## UI
- Booking Detail stage card: quote number + "View quote PDF", link status, and a document chain line (Quote → Invoice → Credit note, filled in later steps).
- Send Payment Request panel: show "A Zoho quote will be created and emailed with the link".
- Dealer portal: the pending payments list shows the quote number and a quote PDF download.

## Tests
A quote and link are created with matching amounts (inclusive and exclusive GST, IGST and CGST/SGST). An amount mismatch blocks the link. A job retried after a Zoho timeout doesn't duplicate the quote. Cancel declines the estimate. The email has the quote PDF and the link in the booking's thread.

## Done when
In mock mode (and against the Zoho test org in ZOHO_MODE=test), creating a request produces a Zoho quote and a Razorpay link, emailed together. Update CLAUDE.md. Finish with a SHORT summary.
