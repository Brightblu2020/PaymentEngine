# Task: Step 6e – Razorpay settlements (T+2 with holiday rule)

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse RazorpayClient (mock + real), the job runner, reconciliation and report exporters, don't print whole files, keep the final summary short.

## Rule
Razorpay settles T+2, with money in our bank before 21:00 IST:
- Regular: Day 0 payments received → Day 1 skip → Day 2 credited.
- Holiday: if Day 2 is a bank holiday, move to the next banking day (Day 3, and so on).

## Settings (Admin, versioned + audited), Settings → Company & GST → Settlements
- day0_cutoff_time (default 23:59 IST): payments after it count as the next day.
- sunday_is_skip_day (default ON).
- Bank holiday list: table bank_holidays (date, name). Add/delete in the UI, plus upload a CSV (date,name) for the year.
- settlement_credit_time (default 21:00 IST).

## Data
- `settlements`: id, razorpay_settlement_id unique, utr, amount_paise (net), fees_paise, tax_on_fees_paise, gross_paise, status, settled_at, expected_date, created_at.
- `settlement_items`: settlement_id, razorpay_payment_id / razorpay_refund_id, type (PAYMENT / REFUND / ADJUSTMENT), amount_paise, fee_paise, tax_paise.
- Every payment gets expected_settlement_date (computed from the rules above at capture) and settlement_id once matched.

## Jobs
- Daily (and "Fetch now"): pull settlements and their settlement recon items from Razorpay for the last 7 days via RazorpayClient. In mock mode, generate settlements from captured payments using the T+2 rule. Upsert, and match items to payments and refunds.
- Late check at settlement_credit_time + 15 min: any payment past its expected date with no settlement → reconciliation flag "Settlement late". Also flag fee mismatches and payments missing from a settlement.
- If post_razorpay_fees_to_zoho is ON: post the fees + GST on fees per settlement to Zoho as an expense (account from Settings). Default OFF: report only.

## UI
- Settlements screen (Admin, Manager, Accountant): list with expected vs actual date, gross, fees, GST on fees, net, UTR and status (On time / Late / Pending). The detail view shows every payment and refund in it, with booking, dealer and Zoho invoice number.
- Booking Detail and dealer payment history show the settlement status per payment.

## Tests
Expected date: a weekday payment → +2 days; Day 2 on a holiday → next banking day; Sunday skip on and off; a payment after the cut-off counts as the next day. Matching items to payments and refunds. Late flag raised at the right time. Fee totals match.

## Done when
Settlements show in mock mode with correct expected dates and late flags, and the holiday list can be uploaded. Update CLAUDE.md. Finish with a SHORT summary.
