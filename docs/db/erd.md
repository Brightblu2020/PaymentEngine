# Database (after Step 5i)

PostgreSQL, managed by Prisma (`apps/api/prisma/schema.prisma`). Main tables have a uuid `id`
(used by every foreign key) and a prefixed `public_id` that is safe to show in UIs and APIs
(`oem_`, `dlr_`, `sku_`, `usr_`, `prq_`, `pay_`, `inv_`, `rfd_`, `apc_`; bookings use `BK-YY-NNNNNN`).
Money is integer paise. `version` columns are groundwork for optimistic locking and the later Firestore sync.

```mermaid
erDiagram
  oems ||--o{ dealers : "owns"
  oems ||--o{ oem_charger_skus : enables
  charger_skus ||--o{ oem_charger_skus : "enabled for"
  oems ||--o| oem_pricing : "prices"
  oems ||--o{ oem_email_templates : "7 templates"
  oems ||--o{ users : "OEM users"
  dealers ||--o{ users : "dealer users (future)"
  oems ||--o{ bookings : has
  dealers ||--o{ bookings : "dealer (dealer_id, oem_id)"
  charger_skus ||--o{ bookings : "charger"
  api_clients ||--o{ bookings : "created (API)"
  bookings ||--|{ booking_stages : "SURVEY + INSTALLATION_KIT"
  booking_stages ||--o{ payment_requests : "links sent"
  booking_stages ||--o{ payments : "payments"
  payment_requests ||--o{ payments : "paid by"
  payment_allocations ||--o{ zoho_documents : "tax invoice, payment entry"
  payment_requests ||--o{ zoho_documents : "quote"
  refunds ||--o{ zoho_documents : "sales return, credit note"
  zoho_documents ||--o{ zoho_documents : "parent (chain)"
  dealers ||--o{ zoho_documents : "billed to"
  payments ||--o{ refunds : refunded
  bookings ||--o{ follow_ups : "dealer follow-ups"
  dealers ||--o{ follow_ups : ""
  bookings ||--o{ commissionings : "charger commissioning"
  commissionings ||--o{ commissioning_photos : photos
  users ||--o{ user_oem_access : "limited to"
  oems ||--o{ user_oem_access : ""
  oems ||--o{ dealer_imports : "uploads"
  api_clients ||--o{ api_keys : keys
  api_clients ||--o{ idempotency_keys : "replay guard"
  api_clients ||--o{ outbound_webhooks : endpoints
  outbound_webhooks ||--o{ outbound_webhook_deliveries : attempts
  reconciliation_runs ||--o{ reconciliation_items : findings
  razorpay_settlements ||--o{ payments : settles
```

| Table | One line |
|---|---|
| `oems` | Vehicle makers (Honda, Hyundai…): code, invoice client code, status DRAFT/ACTIVE/SUSPENDED, logo, support contact. |
| `oem_pricing` | The OEM's Survey/Kit amounts and GST mode (INCLUSIVE default). Required to unlock; there are no global amounts. |
| `oem_email_templates` | The OEM's 7 dealer email templates (subject, body, keep-in-thread, version). Copied from the global defaults when the OEM is created. Sender name and logo switch are on `oems`. |
| `dealers` | Owned by one OEM: `oem_id`, `dealer_code` (unique per OEM), GSTIN, billing address, emails, active. The same GSTIN may exist under several OEMs as separate rows. |
| `charger_skus` | Global charger master, same data as Firestore `charger_master_data` (modelCode = sku_code). |
| `oem_charger_skus` | SKUs enabled for an OEM (New Booking shows only these). |
| `bookings` | uuid id, `public_id` BK-…, `oem_booking_id` unique per OEM, dealer of the same OEM (composite FK), SKU, customer/site, email thread, source + api_client. |
| `booking_stages` | The two payment stages of a booking with amount, GST snapshot and status (interlock lives here). |
| `payment_requests` | Razorpay payment links sent for a stage; `reference_id` = `<public_id>-<STAGE>-<n>`. |
| `payments` | Captured or failed payments from webhooks/poller; refunded total. |
| `zoho_documents` | Every Zoho Books document (Step 6a): quote, tax invoice (one per allocation), customer payment, sales return, credit note, credit note refund. Numbers from Zoho auto-numbering; amounts, GST split, PDF path, links to booking/stage/request/allocation/refund and the parent document. Replaces `invoices`, `invoice_counters` and `oem_invoice_settings` (custom series retired; old rows moved with their number in `raw_response`). |
| `refunds` | Maker-checker refunds (Manager, or the Admin who raised it: `self_approved`), per allocation (null only for bulk-payment excess). |
| `payment_allocations` | The part of a captured payment applied to one request/stage: one per link payment, one per request in a bulk payment. Invoices, receipts and refunds are per allocation. |
| `payment_batches` / `payment_batch_items` | A dealer's bulk payment (BTCH-…): one Razorpay Order for several open requests; items PENDING / APPLIED / EXCESS / RELEASED; 30-minute expiry. |
| `permissions` / `role_permissions` / `user_permission_overrides` | Per-user access control: catalog with allowed org types, role defaults, and ALLOW/DENY overrides (reason nullable, not asked since Step 5j). |
| `follow_ups` | Dealer follow-ups (CALL/WHATSAPP/EMAIL/VISIT/RESEND), optionally on a booking. |
| `commissionings` / `commissioning_photos` | Charger commissioning from the mobile app; one active per booking. |
| `commissioning_counters` | Gap-free commissioning report numbers per FY. |
| `users` | Logins: `org_type` BRIGHTBLU / OEM / DEALER, `role` (ADMIN, MANAGER, OPERATIONS, ACCOUNTANT; OEM_USER read-only; OEM_ADMIN and DEALER_USER reserved, login refused), `oem_id` (OEM and DEALER users), `dealer_id` (DEALER users), `preferred_oem_id` = the top-bar OEM switcher. |
| `user_oem_access` | Limits a BRIGHTBLU user to some OEMs (no rows = all OEMs). OEM users always see only their `oem_id`. |
| `dealer_imports` | Per-OEM dealer-master uploads with counts and rejected rows. |
| `api_clients` | Partner systems (e.g. Tata Power): allowed OEMs and scopes. No endpoints yet. |
| `api_keys` | Hashed partner API keys (prefix, expiry, revoked). |
| `idempotency_keys` | Replay guard for partner POSTs: unique (api_client, key) with the first response. |
| `outbound_webhooks` / `outbound_webhook_deliveries` | Partner notification endpoints and delivery attempts. Not sent yet. |
| `settings` / `settings_history` | Global key/value settings (GST rate, company, {BRAND}, default email templates, support contact). History also records per-OEM changes (`oem:<id>:pricing`, `oem:<id>:invoice_pattern`, `oem:<id>:email:<KEY>`). |
| `audit_logs` | Append-only log of every write; `actor_type` USER/SYSTEM/API_CLIENT. |
| `email_logs` | Every dealer email with thread headers and status. |
| `jobs` | Background job queue (invoice, PDF, receipt, refund emails, commissioning report). |
| `webhook_events` | Razorpay webhook inbox, idempotent by event ID. |
| `reconciliation_runs` / `reconciliation_items` | Nightly/manual Razorpay reconciliation and its findings. |
| `razorpay_settlements` | Settlements synced from Razorpay. |

## OEM access scope

Every staff request runs inside an OEM scope (`lib/db.ts`): a Prisma client extension adds
`oem_id IN (allowed OEMs)` to every query on bookings, booking stages, payment requests, payments,
invoices, refunds, dealers, follow-ups, commissionings and dealer imports. BRIGHTBLU users get their
`user_oem_access` OEMs (or all); OEM users get exactly their own OEM. Raw SQL uses `scopeSql()`.
`test/step5hGuard.test.ts` calls every GET route as a user limited to one OEM and fails on any leak.
