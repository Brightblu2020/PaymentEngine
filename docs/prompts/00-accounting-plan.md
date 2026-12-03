# Accounting flow – build plan (Steps 6a–6f)

Run the prompts in order. Each one ends with a working app and passing tests. Commit after each.

| Step | Prompt file | What it builds | Needs |
|---|---|---|---|
| 6a | step-6a-zoho-foundation.md | Real Zoho Books connection, Zoho document model, dealer → Zoho contact sync, items per stage, Zoho auto-numbering (custom series retired), sender accounts.receivable@brightblu.com | Zoho test org credentials in .env (mock works without them) |
| 6b | step-6b-quote-with-payment-link.md | Every payment request creates a Zoho Quote + Razorpay link, emailed together | 6a |
| 6c | step-6c-tax-invoice-on-payment.md | On payment: Tax Invoice from the quote + one customer payment per invoice (also for batches), PDF + receipt | 6b |
| 6d | step-6d-refund-sales-return-credit-note.md | On approved refund: Sales Return + Credit Note, refund recorded in Zoho, email | 6c |
| 6e | step-6e-razorpay-settlements.md | T+2 settlement tracking with holiday rule, fees, late-settlement flags | 6c |
| 6f | step-6f-accounts-team-view.md | Accounts team view: daily invoices (today / yesterday / day before / custom), document chain per payment, updated reports and reconciliation flags | 6c–6e |

Open accounts-team questions are built as Admin settings with safe defaults, so nothing is blocked:

| Question | Setting | Default until answered |
|---|---|---|
| Sales return on survey refunds? | Per OEM + stage: "Create sales return on refund" | ON for both stages (as decided) |
| Quote validity | Quote validity days (empty = no expiry date) | Empty |
| Razorpay fee booking in Zoho | "Post Razorpay fees to Zoho" | OFF (report only) |
| Settlement cut-off / Sundays | Day-0 cut-off time, "Sunday is a skip day" | 23:59 IST, ON |
| Bank holiday calendar | Holiday list in Settings (upload CSV) | Empty list |
| Tax invoice date | "Invoice date = payment date (IST)" | ON |
| Replies to accounts.receivable@ | Not a code setting | – |

Decided: batch payments = one Zoho customer payment entry per invoice.
