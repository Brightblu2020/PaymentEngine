# Task: Step 6f – Accounts team view, reports and reconciliation for the new flow

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse the existing screens, report exporters, permission system and reconciliation, don't print whole files, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components.

## 1. Accounts view (sidebar "Accounts", permission accounts.view; on by default for ADMIN, MANAGER, ACCOUNTANT)
- **Daily documents:** quick filters **Today · Yesterday · Day before yesterday · Custom range** (IST), plus OEM and dealer filters and a tab per type (Tax invoices / Quotes / Credit notes / Sales returns). Each row shows:
  - Zoho number and date
  - OEM, OEM booking ID, dealer and GSTIN, stage
  - taxable value, CGST/SGST or IGST, total
  - Razorpay payment ID, batch ID
  - settlement status
  - PDF
  Totals are shown at the top. Export as CSV and PDF.
- **Payment document chain:** open any payment to see Quote → Tax Invoice → Zoho payment entry → (Sales Return → Credit Note → Refund entry) → Settlement, each with its number, date, amount, status and PDF.

## 2. Reports (update the existing ones to Zoho documents; CSV + PDF)
- Collections: payments by stage, OEM and dealer, single vs batch.
- Invoice register: Zoho tax invoices with the GST split (for GST filing checks).
- Refund register: refunds with sales return and credit note numbers and Razorpay refund IDs.
- Razorpay settlements: expected vs actual, gross, fees, GST on fees, net, UTR, payments covered.
- Dealer dues: unchanged, plus the quote number per pending request.

## 3. Reconciliation flags (shown in Accounts and Reconciliation)
- Payment captured with no tax invoice (after the job's final retry)
- Quote created but Razorpay link failed, or the reverse
- Settlement late, or a payment missing from its settlement
- Refund processed with no credit note, or a credit note with no completed refund
- Batch item already paid (excess) not yet refunded
- Zoho total ≠ app total for any document
Each flag links to the booking/payment and can be resolved with a note.

## 4. Permissions
Add the keys accounts.view, accounts.export, settlements.view and settlements.fetch to the permission catalog with sensible role defaults (Accountant: view + export, no fetch). The guardrails and the route coverage test still apply.

## Tests
Date filters at IST boundaries. Totals equal the sum of rows. The chain view shows all linked documents. Each reconciliation flag fires on seeded bad data. Permission checks for Accountant vs Ops.

## Done when
The accounts team can see every Zoho document by day, follow any payment through its full chain, export every report, and work through the reconciliation flags. Update CLAUDE.md. Finish with a SHORT summary.
