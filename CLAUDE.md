# BrightBlu Payment Engine v0.1 – project context

Token budget is limited: read only the files you need, don't print whole files back, keep summaries short.

## What it is
Internal web app to collect two payments per Honda EV home-charger booking from Honda dealerships:
1. **Survey** payment, then 2. **Installation Kit** payment.
Bookings are entered by hand by our team (one at a time, no bulk upload). Later, Tata Power CRM will push bookings via API (same API, `source = API`).

## Stack
- apps/web: React + Vite + TypeScript + Tailwind, React Router. UI follows the Stitch designs in /design/stitch/.
- apps/api: Node + Express + TypeScript, zod validation, Prisma.
- PostgreSQL = primary DB (self-run on the DigitalOcean droplet, BLR, 4 GB / 80 GB, Ubuntu).
- Firebase Firestore = backup copy of every record (added in a later step, via an outbox).
- Web app and invoice PDFs are served only from the droplet.

## Roles (test logins now, Firebase Auth later behind the same AuthProvider interface)
admin@ / manager@ / operations@ / accountant@brightblu.com, password from TEST_USER_PASSWORD.
| Action | Admin | Manager | Ops | Accountant |
|---|---|---|---|---|
| Bookings (view/select dealers), send/resend/disable requests | ✓ | ✓ | ✓ | – |
| Dealer Dues screen, log follow-ups | ✓ | ✓ | ✓ | – (report only) |
| Dealer master (upload, edit, activate/deactivate) | ✓ | – | – | – |
| Request refund | ✓ | ✓ | ✓ | – |
| Approve refund | own requests only (saved as self-approved) | ✓ (never own) | – | – |
| Reconciliation | ✓ | ✓ | – | – |
| View/download invoices, export CSV/PDF | ✓ | ✓ | ✓ | ✓ |
| Settings (amounts, GST & company, invoice format, email, dealer master, charger SKUs, read source) | ✓ | – | – | – |
| Audit log | ✓ | ✓ | – | – |
Accountant sees only Dashboard, Invoices, Reports.

## Bookings, dealers, search (Step 5b)
- Only Booking ID, Dealer and **Charger SKU** are required. Customer and site details are optional (nullable) and can be added later. They are still format-checked when present. Bookings missing them show "Details incomplete". Emails and invoices work without them, because the invoice is billed to the dealer.
- Honda dealer master: Settings → Dealer master (Admin only). Flow: template → CSV/XLSX upload → row-by-row preview (GSTIN 15 characters, and its first 2 digits = state code) → confirm. Upsert by dealer_code, with an optional "deactivate dealers not in file". Dealers are never hard-deleted. Upload history, rejected-rows CSV and audit are kept. New Booking shows only active dealers.
- Multi-OEM is prepared, not built: an `oems` table (Honda, code HD) and `oem_id` on dealers and bookings (default Honda). There is no OEM selector, filter or per-OEM counter. Invoice format stays BB/HD/{FY}/{SEQ:4} with one counter per FY.
- Global search (top bar, `/` or Ctrl+K): booking ID, invoice number, Razorpay payment/link ID, customer phone/name, dealer name/code, charger SKU code/name. Results are grouped and role-aware (Accountant: invoices only). It uses pg_trgm GIN indexes, declared in schema.prisma so `migrate dev` sees no drift.
- Refund from booking: a "Request refund" side panel on paid stage cards (Admin, Manager, Ops). A Manager approves or rejects on the card (never their own request). An Admin can approve or reject a request **they raised** (confirm dialog; saved as `refunds.self_approved` and in the audit log; "Self-approved" badge). Ops and Accountant never approve. A full survey refund with the kit unpaid re-locks the kit after PROCESSED. **Partial refunds are parked** (2026-11-28): a refund must be for the full refundable balance (the API returns 422 `PARTIAL_REFUND_PARKED`; the switch is `PARTIAL_REFUNDS_ENABLED` in `services/refunds.ts`, and the partial code paths are kept for later). A survey refund when the kit is already paid is allowed but flagged (`kit_already_paid`) for the approver.

## Charger SKU, link-only payments, refund approval (Step 5e)
- Charger SKU master (Step 5f): `charger_skus` mirrors Firestore `charger_master_data` (modelCode = `sku_code`, modelName, chargerType, warrantyPeriodInDays, connectorStandardN/connectorTypeN → ordered `connectors` jsonb, warrantyDetails.inclusions/exclusions → ordered text[], document ID → `firestore_doc_id`). The mapping lives only in `services/charger-sku.mapper.ts`. The app **never writes to Firestore** (`charger_master_data`, `chargers`); there is no Firebase SDK. SKUs come from the Admin UI or a JSON export: `npm run skus:import-firestore -w apps/api -- --file <export.json> [--apply]` (dry run by default; JOLT-LITE placeholder is deleted if unused, else deactivated).
- Settings → Charger SKUs (Admin): list with search and filters; form with SKU code (read-only after creation), model name, charger type and connector comboboxes, warranty days, ordered connectors and inclusion/exclusion lists (≤300 chars, no empty lines), live preview. Every change audited (before/after). Delete only when no booking uses it (409 `SKU_IN_USE`), else deactivate.
- `bookings.charger_sku_id` is required (dropdown "modelCode – modelName" below Car model, active SKUs only). `POST /bookings` takes `charger_sku` (or `chargerSku`) as modelCode or id; 422 `UNKNOWN_SKU` / `INACTIVE_SKU`. `GET /bookings/:id` returns the SKU with the Firestore field names. Contract in docs/api/bookings.md.
- The SKU shows on the Bookings list (column + filter), Booking Detail header, global search, Dealer Dues drill-down, Reports (Collections and Invoice register column; SKU filter), CSV/PDF. The Installation Kit invoice line adds "modelName (modelCode)" (`invoiceLineDescription`); the Survey line does not. Booking Detail shows a Charger card (type, connectors, warranty, inclusions/exclusions).
- UPI QR was removed completely (code, DB, UI, emails). Payment requests are Razorpay payment links only; `channel` stays (enum with only RAZORPAY_LINK) so another channel can be added later. The request API rejects any other channel (400). Old `qr_code.*` webhooks are answered 200 and ignored.

## Dashboard, Dealer Dues, GST & Company (Step 5c)
- Dashboard: one `GET /api/v1/dashboard` call computed in SQL. It returns `today` and `thisMonth` blocks (Asia/Kolkata day and month boundaries) with requests sent, payments received, collected (net of processed refunds), refunds and new bookings. A `now` block holds point-in-time figures: pending, pending > 7 days, open mismatches, refunds awaiting approval. Tiles open pre-filtered lists. A "Follow-ups due today" list shows the latest follow-up per dealer when its next date is today or earlier.
- Dealer Dues (Admin, Manager, Ops; the Accountant gets it as a report): pending = SENT requests (not paid, not cancelled) at the request's saved total. Survey and kit are kept separate. Age counts from the request's `created_at` (a resend does not reset it). Ageing buckets are 0–7 / 8–15 / 16–30 / 30+ days. A dealer drill-down is available. `follow_ups` (CALL/WHATSAPP/EMAIL/VISIT/RESEND) are audited, and every Resend auto-logs a RESEND.
- GST & Company (Settings, Admin): company details (PAN and state derived from GSTIN), GST rate and mode, SAC/HSN and line description per stage, reverse charge fixed at No, and an IRN toggle (stored only). The `COMPANY_STATE` env variable is gone. CGST/SGST vs IGST compares the company state code (from settings) with the dealer's state (first 2 digits of the dealer's GSTIN). Changes apply to new invoices only and must match Zoho Books.

## Email templates (Step 5d)
- Settings → Email: 7 templates (payment request, failed, cancelled, received, receipt, refund initiated, refund processed), each with an editable Subject and Body.
- Placeholders use `{snake_case}`, e.g. {booking_id}, {dealer_name}, {stage}, {amount}, {gst_breakdown}, {invoice_number}, {payment_link}, {refund_amount}, {refund_id}, {support_contact}, {company_name}, {date}, {thread_subject}. Old `{{camelCase}}` saved text is read as the new names.
- Subject rule: the first email's subject (payment request) is fully editable and becomes the thread subject. In-thread emails default to "Re: {thread_subject}". A custom in-thread subject is used only when "Keep in thread" is off; it is then sent with a warning stored on email_logs.warning.
- Validation: subject required and ≤150 characters; unknown placeholders return 422. "Send test" sends a 2-email thread to Mailpit. Changes are versioned in settings_history and the audit log.
- Note: Mailpit has no conversation view. Check threading by the In-Reply-To/References headers, or in a real Gmail/Outlook inbox.

## Business rules (must hold everywhere)
- Each booking has two stages: SURVEY (starts PAUSE) and INSTALLATION_KIT (starts LOCKED).
- **Interlock:** a kit payment request is allowed only after the Survey payment is PAID. Enforced in the backend inside a DB transaction (row lock), not just in the UI. Survey refunded before kit paid → kit locks again.
- Stage flow: Survey PAUSE → INITIATE_SURVEY (on payment; kit unlocks → KIT_PAYMENT_PENDING) → kit paid → INITIATE_INSTALLATION.
- Channel: RAZORPAY_LINK only (no expiry). One open link per stage; a new link needs the old one cancelled first.
- Payment confirmation only via Razorpay webhooks (payment_link.paid), signature-verified, idempotent by event ID; 15-min poller + nightly reconcile as safety net.
- GST 18% on both stages; Admin sets amounts, rate and mode: INCLUSIVE (default, taxable = amount ÷ 1.18) or EXCLUSIVE (GST on top). Save mode/rate on each request. CGST 9% + SGST 9% if dealer in our state, else IGST 18%. Invoices billed to the dealer (B2B, GSTIN).
- Invoice number: BB/HD/{FY}/{SEQ:4} e.g. BB/HD/26-27/0001, gap-free counter per FY (SELECT … FOR UPDATE), resets 1 April, ≤16 chars. Created in Zoho Books with auto-numbering off.
- Invoice PDF saved at /var/lib/brightblu-payments/invoices/<FY>/BB-HD-26-27-0001.pdf, downloaded only through the API.
- Emails to dealers come from a no-reply address with no Reply-To, always to the dealer's current emails. **One email thread per booking**: the first dealer email (normally the Survey request) starts the thread, and its Message-ID and subject are saved on the booking (`email_thread_*`). Every later email replies in it: Survey/Kit requests, resends, failed, cancelled, received, receipt and refund. Each uses In-Reply-To = the thread's last Message-ID, References = root + recent (max 10), Subject = "Re: <thread subject>". All sending goes through `sendBookingEmail()` (services/emailThread.ts), with a per-booking lock. If the invoice is not ready 30 min after payment, "payment received" goes first and the invoice follows in a second reply.
- Cancellation email: only on a **manual** cancel ("this link is no longer valid"; the reason is included only when "include reason in email" is ticked). Automatic closes (e.g. a kit link cancelled when the survey is refunded) send no cancellation email.
- Refund emails: REFUND_PROCESSED is always sent (from the webhook). "Refund initiated" is sent on approval only when enabled in Settings (off by default). FAILED or REJECTED refunds send no dealer email.
- Steps after payment run as jobs (create invoice → save PDF → send receipt) with retries; never lose a payment.
- Refunds via Razorpay Refunds API, maker-checker (a Manager approves others' requests; an Admin may self-approve their own, flagged), Zoho credit note.
- Every write logs to audit_logs (append-only).

## Conventions
- Money as integer paise (bigint). Display ₹ in Indian format (₹1,18,000). Dates DD MMM YYYY, timezone Asia/Kolkata.
- API under /api/v1, zod on every route, requireAuth + requireRole middleware, central error handler.
- Reuse the shared UI components (Button, Input, Card, KpiTile, StatusChip, Table, Sidebar, TopBar, Banner); don't duplicate styles.
- Tests: Vitest + supertest for API rules (especially interlock, roles, invoice numbering).

## Build order
1. Foundation, test login, Login + Dashboard ✅
2. Bookings list, New booking, Booking detail ✅
3. Payment requests (Razorpay link; UPI QR removed in 5e), webhooks, emails ✅ (also built early: invoice numbering + placeholder PDF, refunds maker-checker; verified in Razorpay test mode, plus 15-min poller)
4. Zoho invoices, PDFs, receipts, job queue ⏸ parked – waiting for Zoho credentials (job queue, receipts, placeholder PDFs and the ZohoClient adapter with ZOHO_MODE=mock exist)
5. Refunds, reconciliation, reports, audit log, settings ✅ (app DB role bb_app: INSERT/SELECT only on audit_logs; migrations run as owner via MIGRATION_DATABASE_URL)
6. Firestore dual write + read-source switch, Firebase Auth, deployment
