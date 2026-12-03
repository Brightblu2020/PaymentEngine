# BrightBlu Payment Engine v0.1 – project context

Token budget is limited: read only the files you need, don't print whole files back, keep summaries short.

## What it is
Internal web app to collect two payments per EV home-charger booking from OEM dealerships (Honda, Hyundai, …; multi-OEM since Step 5g):
1. **Survey** payment, then 2. **Installation Kit** payment.
Bookings are entered by hand by our team (one at a time, no bulk upload). Later, Tata Power CRM will push bookings via API (same API, `source = API`).

## Stack
- apps/web: React + Vite + TypeScript + Tailwind, React Router. UI follows the Stitch designs in /design/stitch/.
- apps/api: Node + Express + TypeScript, zod validation, Prisma.
- PostgreSQL = primary DB (self-run on the DigitalOcean droplet, BLR, 4 GB / 80 GB, Ubuntu).
- Firebase Firestore = backup copy of every record (added in a later step, via an outbox).
- Web app and invoice PDFs are served only from the droplet.

## Roles (test logins now, Firebase Auth later behind the same AuthProvider interface)
Since Step 5i the table below is only the **default** permissions of each role (see "Permissions" in Step 5i); an Admin can change role defaults and give or take single permissions per user.
admin@ / manager@ / operations@ / accountant@brightblu.com and oemuser.honda@ / oemuser.hyundai@brightblu.com, password from TEST_USER_PASSWORD.
| Action | Admin | Manager | Ops | Accountant | OEM user |
|---|---|---|---|---|---|
| Bookings (view) | ✓ | ✓ | ✓ | – | ✓ own OEM, read-only |
| Create bookings, send/resend/disable requests | ✓ | ✓ | ✓ | – | – |
| Dealer Dues screen, log follow-ups | ✓ | ✓ | ✓ | – (report only) | – |
| OEM dealers (upload, add, edit, activate/deactivate) | ✓ | – | – | – | – |
| Request refund | ✓ | ✓ | ✓ | – | – (sees refunds) |
| Approve refund | own requests only (saved as self-approved) | ✓ (never own) | – | – | – |
| Reconciliation | ✓ | ✓ | – | – | – |
| View/download invoices, export CSV/PDF | ✓ | ✓ | ✓ | ✓ | ✓ own OEM |
| Global settings and OEM settings, BrightBlu and OEM users | ✓ | – | – | – | – |
| Audit log (needs access to all OEMs) | ✓ | ✓ | – | – | – |
Accountant sees only Dashboard, Invoices, Reports, Payment batches. OEM user sees only Dashboard, Bookings, Invoices, Refunds, Reports. Dealer user (dealer.<name>@brightblu.com in the seed) sees only the dealer portal.

## Bookings, dealers, search (Step 5b)
- Only Booking ID, Dealer and **Charger SKU** are required. Customer and site details are optional (nullable) and can be added later. They are still format-checked when present. Bookings missing them show "Details incomplete". Emails and invoices work without them, because the invoice is billed to the dealer.
- Dealer master upload is per OEM (OEM settings → Dealers, Admin only). Flow: template → CSV/XLSX upload → row-by-row preview (GSTIN 15 characters, and its first 2 digits = state code) → confirm. A known dealer code of that OEM updates; otherwise a new dealer of that OEM is added. Optional "deactivate this OEM's dealers not in file". Dealers are never hard-deleted. Upload history, rejected-rows CSV and audit are kept.
- Global search (top bar, `/` or Ctrl+K): booking ID, invoice number, Razorpay payment/link ID, customer phone/name, dealer name/code, charger SKU code/name. Results are grouped and role-aware (Accountant: invoices only). It uses pg_trgm GIN indexes, declared in schema.prisma so `migrate dev` sees no drift.
- Refund from booking: a "Request refund" side panel on paid stage cards (Admin, Manager, Ops). A Manager approves or rejects on the card (never their own request). An Admin can approve or reject a request **they raised** (confirm dialog; saved as `refunds.self_approved` and in the audit log; "Self-approved" badge). Ops and Accountant never approve. A full survey refund with the kit unpaid re-locks the kit after PROCESSED. **Partial refunds are parked** (2026-11-28): a refund must be for the full refundable balance (the API returns 422 `PARTIAL_REFUND_PARKED`; the switch is `PARTIAL_REFUNDS_ENABLED` in `services/refunds.ts`, and the partial code paths are kept for later). A survey refund when the kit is already paid is allowed but flagged (`kit_already_paid`) for the approver.

## Charger SKU, link-only payments, refund approval (Step 5e)
- Charger SKU master (Step 5f): `charger_skus` mirrors Firestore `charger_master_data` (modelCode = `sku_code`, modelName, chargerType, warrantyPeriodInDays, connectorStandardN/connectorTypeN → ordered `connectors` jsonb, warrantyDetails.inclusions/exclusions → ordered text[], document ID → `firestore_doc_id`). The mapping lives only in `services/charger-sku.mapper.ts`. The app **never writes to Firestore** (`charger_master_data`, `chargers`); there is no Firebase SDK. SKUs come from the Admin UI or a JSON export: `npm run skus:import-firestore -w apps/api -- --file <export.json> [--apply]` (dry run by default; JOLT-LITE placeholder is deleted if unused, else deactivated).
- Global settings → Charger SKU master (Admin): list with search and filters; form with SKU code (read-only after creation), model name, charger type and connector comboboxes, warranty days, ordered connectors and inclusion/exclusion lists (≤300 chars, no empty lines), live preview. Every change audited (before/after). Delete only when no booking uses it (409 `SKU_IN_USE`), else deactivate.
- `bookings.charger_sku_id` is required (dropdown "modelCode – modelName" below Car model, active SKUs only). `POST /bookings` takes `charger_sku` (or `chargerSku`) as modelCode or id; 422 `UNKNOWN_SKU` / `INACTIVE_SKU`. `GET /bookings/:id` returns the SKU with the Firestore field names. Contract in docs/api/bookings.md.
- The SKU shows on the Bookings list (column + filter), Booking Detail header, global search, Dealer Dues drill-down, Reports (Collections and Invoice register column; SKU filter), CSV/PDF. The Installation Kit invoice line adds "modelName (modelCode)" (`invoiceLineDescription`); the Survey line does not. Booking Detail shows a Charger card (type, connectors, warranty, inclusions/exclusions).
- UPI QR was removed completely (code, DB, UI, emails). Payment requests are Razorpay payment links only; `channel` stays (enum with only RAZORPAY_LINK) so another channel can be added later. The request API rejects any other channel (400). Old `qr_code.*` webhooks are answered 200 and ignored.

## Multi-OEM and partner-API groundwork (Step 5g)
- OEMs (Global settings → OEMs, Admin): created as DRAFT; **Unlock** only when the checklist passes (invoice client code set and unique, Survey and Kit amounts set in the OEM's Pricing, all 7 email templates, ≥1 active dealer, ≥1 active SKU). ACTIVE = new bookings; SUSPENDED = no new bookings or payment requests, but open links, payments and refunds still complete (suspend needs a confirm with the open-request count). An OEM with bookings or users is never deleted. Logo (PNG/JPEG/WebP ≤300 KB), optional support contact (overrides the global one in that OEM's emails). Honda is seed data (code HONDA, client HD, ACTIVE). Every change is audited.
- Dealers and prices: see Step 5h. Charger SKUs stay global; `oem_charger_skus` enables them per OEM.
- Bookings: uuid `id` (internal, every FK), `public_id` `BK-YY-NNNNNN` (URLs, emails, APIs), `oem_booking_id` (the OEM's ID, unique per OEM, so two OEMs may use the same number). `resolveBooking()` accepts any of them; an OEM ID used by two OEMs → 409 `AMBIGUOUS_BOOKING_ID`. Old `/bookings/<OEM ID>` links redirect to the BK- URL. Razorpay `reference_id` = `<public_id>-<STAGE>-<n>`. New Booking: OEM first (ACTIVE OEMs only), then that OEM's dealers and SKUs. New bookings need an ACTIVE OEM, a linked active dealer and an enabled SKU. The mobile commissioning app still sends the OEM booking ID (contract unchanged).
- OEM scope (`services/oemScope.ts`, enforced centrally since 5h) on every staff query: user OEM access (`user_oem_access`; no rows = all OEMs; Global settings → BrightBlu users, Admin) and the top-bar **OEM switcher** (`users.preferred_oem_id`, remembered per user, "All OEMs" = null). Lists, dashboard, dues, reports and exports, search and recon follow the scope and show an OEM column with "All OEMs"; single records outside the user's OEMs → 403 `OEM_FORBIDDEN`. Settlements are not split by OEM.
- Emails: placeholders {oem_name} and {oem_booking_id} ({booking_id} is also the OEM booking ID); header shows the OEM; templates are per OEM since 5h; thread rule unchanged.
- Partner-API groundwork, **no endpoints yet**: public IDs on main tables, `version` columns, `api_clients` (allowed OEMs, scopes), `api_keys` (hash only), `idempotency_keys`, `outbound_webhooks` + deliveries, `bookings.api_client_id`, `audit_logs.actor_type` (set by a DB trigger; pre-5g rows stay NULL; the log is never rewritten). Drafts: docs/api/openapi.yaml, docs/db/erd.md.
- Migration check: `npm run db:verify-multi-oem -w apps/api -- --snapshot|--compare <file>` (row counts + link checks). Rehearse migrations on a copy of the dev DB first.

## OEM-specific settings, organisations, OEM-owned dealers (Step 5h)
- **Global settings** (Admin): OEMs (list, create → setup wizard, unlock, suspend), Company & GST (GST rate only), Charger SKU master, BrightBlu users, default email templates (only copied into new OEMs, never sent), System (read source). **OEM settings** (`/settings/oems/:id`): Profile · Pricing · Email templates · Dealers · Charger SKUs · Users. The new-OEM wizard walks the same steps, then the unlock checklist.
- **Users** have `org_type` BRIGHTBLU / OEM / DEALER. BrightBlu roles unchanged. **OEM_USER**: read-only, exactly their own OEM (no switcher; top bar shows their OEM). **OEM_ADMIN is on hold** (enum only; login 403 "role not enabled"); its work (OEM users, OEM settings) is done by the BrightBlu ADMIN. DEALER_USER: enum + `dealer_id` only, login refused. Test-mode "invite" = create the user with TEST_USER_PASSWORD. Every user/access change is audited.
- **Central access scope** (`lib/db.ts`): requireAuth runs each request in an AsyncLocalStorage store; a Prisma client extension adds `oem_id IN allowed` to every query on bookings, stages, requests, payments, zoho documents, refunds, dealers, follow-ups, commissionings, dealer imports. Code outside a request (jobs, webhooks, poller, mobile app) is unscoped; `unscoped()` is for access checks (another OEM → 403, missing → 404). Raw SQL must use `scopeSql()`. Non-BrightBlu users get 403 READ_ONLY on every write. `test/step5hGuard.test.ts` calls every GET route as users limited to one OEM and fails on a leak.
- **Dealers are OEM-owned**: `dealers.oem_id` required, `dealer_code` unique per OEM, the same GSTIN may exist under several OEMs; `oem_dealers` is gone. Bookings reference (dealer_id, oem_id).
- **Pricing per OEM only** (`oem_pricing`, required to unlock; no global amounts). GST rate and company GST stay global.
- Invoice numbering per OEM was **retired in Step 6a**: all document numbers come from Zoho Books auto-numbering (see "Accounting flow").
- **Emails per OEM** (`oem_email_templates`, 7 keys): sending always uses the booking's OEM templates, sender display name (`oems.email_sender_name`; the accounts.receivable@ address stays global), support contact and optional inline logo (`email_show_logo`, cid attachment). Step 5d rules unchanged.
- Dev reset: `npm run db:reset -w apps/api` (dev only) migrates an empty DB and seeds Honda + Hyundai (15 bookings each, 3 dealers, an OEM user) and the SKUs from `prisma/seed-data/charger_master_data.json`.

## Dealer portal, bulk payment, permissions (Step 5i)
- **Dealer users** (DEALER_USER, org DEALER, one dealer): managed by the Admin in OEM settings → Dealers → [dealer] → Users. The central scope also filters by `dealer_id` (bookings, stages, requests, payments, allocations, zoho documents, refunds, batches; never follow-ups or dealer imports). They may call only `/api/v1/auth`, `/me`, `/oems` and `/dealer/*` (else 403 `DEALER_PORTAL_ONLY`) and write only `/dealer/payment-batches`. The guard test also runs as a dealer user.
- **Portal** (`/dealer/*`, web `/dealer`): Dashboard (outstanding, Survey/Kit, ageing, paid today/month, last payment), Bookings (read-only, dealer timeline without audit data), Pending payments (checkboxes, select all, running total, Pay selected / Pay; "Payment in progress" items locked), Payments, Invoices (PDF), Refunds (read-only), Statement (report type `statement`, CSV/PDF).
- **Allocations**: `payment_allocations` = the part of a payment applied to one request/stage. A link payment has one; a bulk payment one per request. Tax invoices (one `zoho_documents` INVOICE per allocation), receipts (in each booking's own thread), refunds (limited to the allocation, partial Razorpay refund on a bulk payment) and stage updates work per allocation. `applyAllocation()` (services/payments.ts) is the one place a request gets paid. `payments.booking_stage_id` is null for bulk payments. Refunds without an allocation are only for bulk-payment excess.
- **Bulk payment** (`payment_batches`, `BTCH-…` from `next_batch_public_id()`): the dealer selects ≤100 SENT requests → items re-checked under a row lock (this dealer, same amount, not in another active batch) → Razorpay **Order** (receipt = batch id) paid in Standard Checkout (mock mode: `/simulate`). `order.paid` / `payment.captured` → `captureBatch()` in one transaction: payment (channel RAZORPAY_ORDER), one allocation per open item, the item's own link cancelled without email. Items paid meanwhile become EXCESS: batch PARTIALLY_APPLIED and an automatic refund request ("Already paid via link") for normal approval. Unpaid batches expire after 30 min (job `EXPIRE_PAYMENT_BATCH`). The poller and reconciliation cover missed webhooks (`BATCH_TOTAL_MISMATCH`, `BULK_EXCESS_NOT_REFUNDED`); the dashboard shows unrefunded excess. Staff: Payment batches page (batches.view); booking detail shows "Paid via bulk payment BTCH-…".
- **Permissions** (`services/permissions.ts`, tables `permissions`, `role_permissions`, `user_permission_overrides`): one catalog of keys with the org types allowed to hold each; role defaults (seeded once to the role table above by `ensurePermissionCatalog()` at start, in the seed and test reset; Admin edits are never overwritten); per-user ALLOW / DENY overrides (no reason asked since Step 5j; `user_permission_overrides.reason` is nullable and old values are kept). Effective = role defaults + ALLOW − DENY, limited to the org type; the OEM/dealer scope still applies on top. Cached by `users.permissions_version` (bumped on every change → applies on the next request). `/auth/me` returns them; the web hides menus, buttons and fields with `useAuth().can()`.
- **Enforcement**: every route has `requirePermission(...)` or an explicit `anySignedIn`; `requireRole` remains only for the dealer portal's org type. `test/step5iPermissions.test.ts` discovers every route and fails if one has no access check, or a write checks only a ".view" key. Refund approval keeps maker-checker (Admin: own requests only; anyone else with refunds.approve: others' only). Without `customer_pii.view` phone, email, address and pincode are masked and booking edits never write them back.
- **Guardrails**: a permission only for its allowed org types (e.g. refunds.approve never for OEM or dealer users); at least one active BrightBlu user keeps settings.users (LAST_ADMIN); an Admin cannot remove their own settings.users (SELF_LOCKOUT). Settings → Users & access: users of every org type (filters), per-user Access matrix with sources (a toggle saves at once), reset (confirm) and a preview of their sidebar and actions; Roles tab with a confirm showing the users affected. No access change asks for a reason; every change is audited (who, when, before/after).
- Razorpay: enable the **order.paid** webhook event (bulk payments).

## Dashboard, Dealer Dues, GST & Company (Step 5c)
- Dashboard: one `GET /api/v1/dashboard` call computed in SQL. It returns `today` and `thisMonth` blocks (Asia/Kolkata day and month boundaries) with requests sent, payments received, collected (net of processed refunds), refunds and new bookings. A `now` block holds point-in-time figures: pending, pending > 7 days, open mismatches, refunds awaiting approval. Tiles open pre-filtered lists. A "Follow-ups due today" list shows the latest follow-up per dealer when its next date is today or earlier.
- Dealer Dues (Admin, Manager, Ops; the Accountant gets it as a report): pending = SENT requests (not paid, not cancelled) at the request's saved total. Survey and kit are kept separate. Age counts from the request's `created_at` (a resend does not reset it). Ageing buckets are 0–7 / 8–15 / 16–30 / 30+ days. A dealer drill-down is available. `follow_ups` (CALL/WHATSAPP/EMAIL/VISIT/RESEND) are audited, and every Resend auto-logs a RESEND.
- Company & GST (Global settings, Admin): company details (PAN and state derived from GSTIN), GST rate (mode is per OEM), SAC/HSN and line description per stage, reverse charge fixed at No, and an IRN toggle (stored only). The `COMPANY_STATE` env variable is gone. CGST/SGST vs IGST compares the company state code (from settings) with the dealer's state (first 2 digits of the dealer's GSTIN). Changes apply to new invoices only and must match Zoho Books.

## Email templates (Step 5d)
- Email templates (per OEM since 5h): 7 templates (payment request, failed, cancelled, received, receipt, refund initiated, refund processed), each with an editable Subject and Body.
- Placeholders use `{snake_case}`, e.g. {booking_id}, {dealer_name}, {stage}, {amount}, {gst_breakdown}, {invoice_number}, {payment_link}, {refund_amount}, {refund_id}, {support_contact}, {company_name}, {date}, {thread_subject}. Old `{{camelCase}}` saved text is read as the new names.
- Subject rule: the first email's subject (payment request) is fully editable and becomes the thread subject. In-thread emails default to "Re: {thread_subject}". A custom in-thread subject is used only when "Keep in thread" is off; it is then sent with a warning stored on email_logs.warning.
- Validation: subject required and ≤150 characters; unknown placeholders return 422. "Send test" sends a 2-email thread to Mailpit. Changes are versioned in settings_history and the audit log.
- Note: Mailpit has no conversation view. Check threading by the In-Reply-To/References headers, or in a real Gmail/Outlook inbox.

## Accounting flow (Steps 6a–6f, replaces the Step 4 invoice plan)
- Payment request → Zoho **Quote** (Zoho API: Estimate) for the dealer's Zoho contact + Razorpay link, emailed together. Zoho's total must equal ours to the paisa, else no link is sent.
- Payment received → Zoho **Tax Invoice** from that quote + **one Zoho customer payment per invoice** (a batch payment of 19 requests = 19 invoices and 19 payment entries, each with the same Razorpay payment ID).
- Refund approved and initiated → Zoho **Sales Return** + **Credit Note**; the refund is recorded on the credit note once Razorpay says PROCESSED.
- Every Zoho document is stored in `zoho_documents` (type, zoho_id, zoho_number, amounts, parent document, links to booking/stage/request/allocation/refund).
- `services/zoho/` holds the adapter: `RealZohoClient` (OAuth refresh token, India DC: accounts.zoho.in, www.zohoapis.in/books/v3, organization_id = ZOHO_ORG_ID; token cached and refreshed on 401; timeouts, 429 and 5xx retried with backoff; tokens never logged) and `MockZohoClient` (in-memory auto-numbering, ZOHO_MODE=mock). Env: ZOHO_MODE mock|test|live, ZOHO_DC, ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_ORG_ID. Settings → System shows the connection (`GET /api/v1/admin/zoho/health`, settings.system).
- Dealers → Zoho contacts (`services/dealerZoho.ts`): `dealers.zoho_contact_id` + `zoho_sync_status` (NOT_SYNCED / SYNCED / FAILED) + error. Job SYNC_DEALER_ZOHO on dealer create, on an edit or upload that changes name, GSTIN, emails or address; it updates the known contact, else finds one by GSTIN, else creates it (GST treatment business_gst, place of supply from the GSTIN state code). OEM settings → Dealers: "Sync with Zoho" (all active dealers, or Retry per dealer) shows the status per dealer. A payment request for a dealer without a Zoho contact is refused (409 `DEALER_NOT_SYNCED`). Test helper `createDealer` makes dealers already synced; the seed syncs them through the adapter.
- Open accounts-team questions are Admin settings with safe defaults (docs/prompts/00-accounting-plan.md).

## Business rules (must hold everywhere)
- Each booking has two stages: SURVEY (starts PAUSE) and INSTALLATION_KIT (starts LOCKED).
- **Interlock:** a kit payment request is allowed only after the Survey payment is PAID. Enforced in the backend inside a DB transaction (row lock), not just in the UI. Survey refunded before kit paid → kit locks again.
- Stage flow: Survey PAUSE → INITIATE_SURVEY (on payment; kit unlocks → KIT_PAYMENT_PENDING) → kit paid → INITIATE_INSTALLATION.
- Channel: RAZORPAY_LINK only (no expiry). One open link per stage; a new link needs the old one cancelled first.
- Payment confirmation only via Razorpay webhooks (payment_link.paid; order.paid / payment.captured for dealer bulk payments), signature-verified, idempotent by event ID; 15-min poller + nightly reconcile as safety net.
- GST 18% on both stages; Admin sets the OEM's amounts and mode (OEM settings → Pricing) and the global rate: INCLUSIVE (default, taxable = amount ÷ 1.18) or EXCLUSIVE (GST on top). Save mode/rate on each request. CGST 9% + SGST 9% if dealer in our state, else IGST 18%. Invoices billed to the dealer (B2B, GSTIN).
- Document numbers (quote, tax invoice, payment, sales return, credit note) come only from **Zoho Books auto-numbering**. Our own series (BB/HD/26-27/0001) is retired.
- Zoho PDFs are saved at /var/lib/brightblu-payments/zoho/<type>/<FY>/<zoho_number>.pdf (dev: ./storage/zoho/...) and downloaded only through the API.
- Emails to dealers come from "BrightBlu Accounts <accounts.receivable@brightblu.com>" (env ACCOUNTS_FROM; display name per OEM) with Reply-To the same address, always to the dealer's current emails. **One email thread per booking**: the first dealer email (normally the Survey request) starts the thread, and its Message-ID and subject are saved on the booking (`email_thread_*`). Every later email replies in it: Survey/Kit requests, resends, failed, cancelled, received, receipt and refund. Each uses In-Reply-To = the thread's last Message-ID, References = root + recent (max 10), Subject = "Re: <thread subject>". All sending goes through `sendBookingEmail()` (services/emailThread.ts), with a per-booking lock. If the invoice is not ready 30 min after payment, "payment received" goes first and the invoice follows in a second reply.
- Cancellation email: only on a **manual** cancel ("this link is no longer valid"; the reason is included only when "include reason in email" is ticked). Automatic closes (e.g. a kit link cancelled when the survey is refunded) send no cancellation email.
- Refund emails: REFUND_PROCESSED is always sent (from the webhook). "Refund initiated" is sent on approval only when enabled in Settings (off by default). FAILED or REJECTED refunds send no dealer email.
- Steps after payment run as jobs per payment allocation (tax invoice → Zoho payment entry → save PDF → send receipt) with retries; never lose a payment. Every Zoho create is looked up by reference number first, so a retry never duplicates a document.
- Refunds via Razorpay Refunds API, maker-checker (a Manager approves others' requests; an Admin may self-approve their own, flagged), then Zoho sales return (setting per OEM + stage) + credit note + refund entry.
- Every write logs to audit_logs (append-only).

## Conventions
- Money as integer paise (bigint). Display ₹ in Indian format (₹1,18,000). Dates DD MMM YYYY, timezone Asia/Kolkata.
- API under /api/v1, zod on every route, requireAuth + requireRole middleware, central error handler.
- Reuse the shared UI components (Button, Input, Card, KpiTile, StatusChip, Table, Sidebar, TopBar, Banner); don't duplicate styles.
- Tests: Vitest + supertest for API rules (especially interlock, roles, invoice numbering). They share one `_test` DB and run in a single fork (vitest.config.ts); never run two test commands at once.

## Build order
1. Foundation, test login, Login + Dashboard ✅
2. Bookings list, New booking, Booking detail ✅
3. Payment requests (Razorpay link; UPI QR removed in 5e), webhooks, emails ✅ (also built early: invoice numbering + placeholder PDF, refunds maker-checker; verified in Razorpay test mode, plus 15-min poller)
4. Zoho invoices ➜ replaced by the accounting flow in Steps 6a–6f (job queue and receipts reused)
5. Refunds, reconciliation, reports, audit log, settings ✅ (app DB role bb_app: INSERT/SELECT only on audit_logs; migrations run as owner via MIGRATION_DATABASE_URL)
5g. Multi-OEM (OEM admin, per-OEM dealers/SKUs/pricing/invoice series, OEM switcher, user OEM access) + partner-API groundwork ✅
5h. OEM-specific settings (Global vs OEM settings, wizard), OEM users (read-only), OEM-owned dealers, central access scope + guard test ✅
5i. Dealer portal + dealer scope, payment allocations, bulk payment (Razorpay Orders), per-user permissions ✅
6a–6f. Accounting flow: Zoho foundation, quote with link, tax invoice on payment, refund documents, Razorpay settlements, accounts team view (in progress, docs/prompts/00-accounting-plan.md)
7. Firestore dual write + read-source switch, Firebase Auth, deployment
