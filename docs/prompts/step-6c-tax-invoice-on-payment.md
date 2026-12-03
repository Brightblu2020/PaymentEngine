# Task: Step 6c – Tax Invoice from the quote on payment, one Zoho payment entry per invoice

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse ZohoClient, zoho_documents, payment allocations, the job runner and email threading, don't print whole files, keep the final summary short.

## Flow (replaces the old CREATE_INVOICE / SAVE_PDF / SEND_RECEIPT jobs)
When a payment is confirmed (webhook or poller, single link or batch), for EACH payment allocation, queue CREATE_TAX_INVOICE → RECORD_ZOHO_PAYMENT → SAVE_INVOICE_PDF → SEND_RECEIPT:
1. CREATE_TAX_INVOICE: create a Zoho invoice from the allocation's quote. Use Zoho's estimate-to-invoice conversion if the API supports it for our org; otherwise create the invoice with exactly the quote's lines, taxes and place of supply, link it to the estimate, and mark the estimate invoiced/accepted. Invoice date follows invoice_date_rule (payment date in IST). reference_number = request public_id. Let Zoho auto-number it. Check that the total equals the allocation amount. Save it as INVOICE in zoho_documents (parent = the quote).
2. RECORD_ZOHO_PAYMENT: **one customer payment per invoice**, also for batch payments: amount = allocation amount, date = payment date, mode = Razorpay (configurable deposit account from Settings), reference = Razorpay payment ID, description = batch public_id if any. Save it as CUSTOMER_PAYMENT.
3. SAVE_INVOICE_PDF: download and store the PDF.
4. SEND_RECEIPT: the tax invoice PDF in the booking's thread, from accounts.receivable@. The 30-minute rule stays: if the invoice isn't ready, send "payment received" first and the invoice in a second reply.
- Idempotency: before each create, look it up by reference_number (invoice) or by reference + invoice (payment), so retries never duplicate documents.
- Failures retry per the job rules. After the final failure, flag it in reconciliation as "Payment without tax invoice".

## UI
- Booking Detail: the document chain shows Quote → Tax Invoice (number, date, PDF) → Payment entry.
- Invoices screen: list Zoho tax invoices (zoho_number), with filters and PDF download (existing permissions).
- Dealer portal: invoice list and PDFs from zoho_documents.

## Tests
A single payment produces 1 invoice + 1 payment entry. A batch of 19 produces 19 invoices + 19 payment entries, each with the same Razorpay payment ID. The invoice total equals the allocation. A retry after a timeout doesn't duplicate. The invoice date is the payment date in IST (test 23:59 and 00:01). The receipt goes in the right thread.

## Done when
Paying a request in mock mode (and in ZOHO_MODE=test) creates the tax invoice from the quote and records the payment in Zoho, and the dealer gets the invoice in the booking's thread. Update CLAUDE.md. Finish with a SHORT summary.
