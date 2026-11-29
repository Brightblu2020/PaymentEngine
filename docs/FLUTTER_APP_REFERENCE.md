# BrightBlu Payment Engine: reference for planning the Tata Power commissioning app

This document describes the **existing BrightBlu Payment Engine** (web app + API + PostgreSQL database). It is meant to be uploaded to a separate planning conversation for a **new Flutter app**. Tata Power technicians will use that app while commissioning (installing and starting up) Honda EV home chargers. The new app will use **this same database** to look up booking IDs.

Everything below reflects the system as built (status: late November 2026). Section 9 lists the open questions the new app's plan must answer.

---

## 1. What the existing system does

- An internal web app for BrightBlu to collect **two payments per Honda EV home-charger booking** from Honda dealerships:
  1. **Survey** payment (site survey), then
  2. **Installation Kit** payment (charger + installation kit).
- The kit payment is **locked until the survey is paid** (the "interlock", enforced in the backend in a DB transaction).
- Payments go through **Razorpay** (payment link or UPI QR). Webhooks confirm them, and a 15-min poller plus a nightly reconciliation catch missed webhooks.
- After payment, background jobs create the **tax invoice** (number `BB/HD/{FY}/{SEQ:4}`, e.g. `BB/HD/26-27/0001`), save the PDF and email a receipt. The invoice is billed to the dealer (B2B, GSTIN). Zoho Books integration is planned (Step 4, parked).
- Bookings are entered by hand by the BrightBlu team. **Tata Power CRM may later push bookings through the API** (`bookings.source = 'API'`).
- Dealers get every email for a booking in **one email thread** from a no-reply address.

### Where commissioning fits

A booking is ready for installation/commissioning when its **Installation Kit stage is paid**:

| Stage (`booking_stages.stage`) | Status flow (`booking_stages.status`) |
|---|---|
| `SURVEY` | `PAUSE` (awaiting payment) → `INITIATE_SURVEY` (survey paid; site survey can happen) |
| `INSTALLATION_KIT` | `LOCKED` (survey not paid) → `KIT_PAYMENT_PENDING` (unlocked, awaiting payment) → `INITIATE_INSTALLATION` (kit paid; **installation/commissioning can start**) |

- A **full survey refund** before the kit is paid sets the survey back to `PAUSE` and the kit back to `LOCKED`.
- A **full kit refund** sets the kit back to `KIT_PAYMENT_PENDING`.
- The existing system has **no commissioning data today**: no installation date, technician, serial number, photos, meter readings or sign-off. Those would be new.

---

## 2. Tech stack and hosting

| Part | Technology |
|---|---|
| Database | **PostgreSQL 16**, self-hosted on a DigitalOcean droplet (Bangalore region, Ubuntu). Dev: Docker, port 5433 |
| Schema / migrations | **Prisma** (`apps/api/prisma/schema.prisma`, migrations in `apps/api/prisma/migrations`). This repo owns the schema |
| API | Node.js + Express 5 + TypeScript, zod validation on every route, base path **`/api/v1`** |
| Web app | React + Vite + TypeScript + Tailwind (served from the same droplet) |
| Payments | Razorpay (links, UPI QR, refunds, webhooks) |
| Email | SMTP (Mailpit in dev), no-reply sender |
| Files | Invoice PDFs and QR images on the droplet disk (`STORAGE_ROOT`), served only through the API |
| Planned | Firebase **Auth** (to replace the current test login, behind an `AuthProvider` interface); **Firestore** as a backup copy of every record (outbox, Step 6); Zoho Books for invoices |

---

## 3. Conventions the new app must follow

| Topic | Rule |
|---|---|
| IDs | Most tables use **UUID** primary keys. **`bookings.booking_id` is a text PK**: the Honda booking ID, stored UPPERCASE, letters/digits plus `- / _`, max 40 characters (e.g. `HND-2026-0001`) |
| Time | All timestamps are `timestamptz` (UTC in the DB). Show dates as **DD MMM YYYY** in **Asia/Kolkata** |
| Money | Integer **paise** (`bigint`), never floats. Show ₹ in Indian format (₹1,18,000) |
| Optional customer data | On `bookings`, customer name, phone, email, address, city, state, pincode and car model are **nullable** (only booking ID + dealer are required). Phone, when present, is a 10-digit Indian mobile number (no +91) |
| Audit | **Every write must add a row to `audit_logs`** (actor, role, action, entity type/ID, before/after JSON, IP). `audit_logs` is **append-only**: a DB trigger blocks UPDATE/DELETE, and the app's DB role cannot change it |
| DB roles | The API connects as **`bb_app`** (full DML except UPDATE/DELETE/TRUNCATE on `audit_logs`). Migrations run as the owner role |
| Schema changes | New tables/columns (e.g. for commissioning) must be added as **Prisma migrations in this repo**, so both apps share one schema history. Indexes must be declared in `schema.prisma` (raw-SQL-only indexes make `prisma migrate dev` try to drop them) |
| Multi-OEM | Prepared but not built: an `oems` table (only Honda, `invoice_client_code = HD`) and `oem_id` on dealers and bookings |

---

## 4. Roles and access today

Current users are BrightBlu staff with one role each (`users.role`):

| Action | ADMIN | MANAGER | OPERATIONS | ACCOUNTANT |
|---|---|---|---|---|
| Bookings, payment requests, dealer dues, follow-ups | ✓ | ✓ | ✓ | – |
| Dealer master (upload/edit dealers) | ✓ | – | – | – |
| Request refund | ✓ | ✓ | ✓ | – |
| Approve refund (never own request) | – | ✓ | – | – |
| Reconciliation, audit log | ✓ | ✓ | – | – |
| Invoices, reports (view/export) | ✓ | ✓ | ✓ | ✓ |
| Settings | ✓ | – | – | – |

There is **no Tata Power / technician role yet**, and no concept of external organisations or users.

### Authentication today

- `POST /api/v1/auth/login` (email + password, test mode) sets an **httpOnly cookie** with a JWT (8 hours). `GET /auth/me` returns the user, and `POST /auth/logout` ends the session. All other routes need the cookie, plus a role check.
- The auth backend sits behind an `AuthProvider` interface (`login`, `verify`, `getUser`). Firebase Auth is planned to replace the test provider without changing routes.
- **Cookie sessions suit a browser, not a mobile app.** A Flutter client will most likely need bearer-token auth (for example a Firebase ID token in an `Authorization` header) and its own role. That is a change to plan in this API, not something that already exists.

---

## 5. Existing API endpoints (base `/api/v1`)

All endpoints use JSON, zod validation and a central error format: `{ "error": { "code", "message", "details?" } }`.

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/health` | public | Liveness |
| POST | `/auth/login` · GET `/auth/me` · POST `/auth/logout` · GET `/auth/config` | public / signed in | Session |
| GET | `/bookings?q&surveyStatus&kitStatus&dealerId&details&from&to&page` | Admin/Manager/Ops | Paged list (20), search by booking ID, customer, phone, dealer |
| GET | `/bookings/:id` | Admin/Manager/Ops | Booking + dealer + both stages (status, amounts, GST, payments, invoice, refunds) + timeline |
| POST / PATCH | `/bookings` · `/bookings/:id` | Admin/Manager/Ops | Create (only ID + dealer required) / edit customer & site details |
| GET | `/dealers?q=` | Admin/Manager/Ops | Active dealers |
| GET | `/search?q=` | signed in | Global search (bookings, invoices, dealers; role-aware) |
| POST | `/bookings/:id/stages/:stage/requests` (+ `/preview`) | Admin/Manager/Ops | Send a Razorpay link / UPI QR |
| POST | `/payment-requests/:id/resend` · `/cancel` | Admin/Manager/Ops | Resend / cancel a request |
| POST | `/webhooks/razorpay` | Razorpay (HMAC) | Payment / QR / refund events |
| GET | `/invoices` · `/invoices/:id/pdf` · exports | all roles | Tax invoices |
| POST | `/payments/:id/refunds` · `/refunds/:id/approve|reject|retry` | see roles | Refunds (maker-checker; partial refunds parked) |
| GET | `/dashboard` | signed in | Today / this month / now counters |
| GET | `/dealer-dues` · `/dealers/:id/dues` · POST `/follow-ups` | Admin/Manager/Ops | Dealer dues and follow-ups |
| GET/POST | `/reconciliation/*` | Admin/Manager | Razorpay vs DB reconciliation |
| GET | `/reports/:type` (+ CSV/PDF export) | all roles | Collections, invoices, refunds, settlements, pending, dealer dues |
| GET | `/audit-logs` | Admin/Manager | Audit trail |
| * | `/settings/*` · `/dealer-master/*` | Admin | Settings, GST/company, email templates, dealer master |

---

## 6. How the new Flutter app should connect (guidance from the existing design)

- **Do not let the mobile app connect to PostgreSQL directly.** The database is on a private droplet, and every write must go through the audit trail and business rules (interlock, statuses). The Flutter app should call the API: either new endpoints in this same API, or a separate service that uses the same DB through the same Prisma schema and rules.
- **Booking lookup by ID** already exists as `GET /bookings/:id`. It returns more than a technician needs (payments, refunds, GST, timeline), and only for BrightBlu roles. A slimmer, role-checked endpoint for the commissioning app is likely needed.
- **Gate commissioning on the kit stage**: only bookings whose `INSTALLATION_KIT` status is `INITIATE_INSTALLATION` should be ready to commission (to be confirmed in planning).
- **New data belongs in new tables.** For example a `commissionings` table linked to `bookings.booking_id`, with technician, dates, charger serial, photos and sign-off, plus its own migration and audit actions. Do not reuse payment tables.
- **Files** (photos, signatures) need a storage decision: the droplet disk behind the API, as invoices do today, or object storage.

---

## 7. Data you can rely on for a booking

| Need | Where |
|---|---|
| Booking ID | `bookings.booking_id` |
| Customer & site (may be empty) | `bookings.customer_name, phone, email, address, city, state, pincode, car_model, remarks` |
| Dealer | `bookings.dealer_id` → `dealers` (name, dealer_code, gstin, emails, phone, billing_address, city, state, pincode, active) |
| OEM | `bookings.oem_id` → `oems` (Honda) |
| Stage status | `booking_stages` (`stage`, `status`, `paid_at`, `unlocked_at`), one row per stage per booking (unique `booking_id + stage`) |
| Kit paid on | `booking_stages.paid_at` where `stage = 'INSTALLATION_KIT'` |
| Created / changed | `bookings.created_at`, `bookings.updated_at` (updated on stage/request changes) |
| History | `audit_logs` (`entity_type` = `booking` / `booking_stage` / `payment_request`, `entity_id` = booking ID or stage/request UUID) |

---

## 8. Database schema (generated from `schema.prisma`)

Table names are the real PostgreSQL names. Column names are the real snake_case names. In "Relations", Prisma field names are shown (e.g. `dealerId` = column `dealer_id`). `@updatedAt` columns are set by the API on every update.

Beyond what is listed here:
- `payment_requests` has a partial unique index: at most one open (`CREATED`/`SENT`) request per channel per stage.
- `pg_trgm` GIN indexes exist on booking ID, customer name, phone, dealer name/code and invoice number.
- `audit_logs` has the append-only trigger.

### Enums

| Enum | Values |
|---|---|
| `Role` | `ADMIN`, `MANAGER`, `OPERATIONS`, `ACCOUNTANT` |
| `BookingSource` | `MANUAL`, `API` |
| `StageType` | `SURVEY`, `INSTALLATION_KIT` |
| `StageStatus` | `PAUSE`, `INITIATE_SURVEY`, `LOCKED`, `KIT_PAYMENT_PENDING`, `INITIATE_INSTALLATION` |
| `GstMode` | `INCLUSIVE`, `EXCLUSIVE` |
| `PaymentChannel` | `RAZORPAY_LINK`, `RAZORPAY_QR` |
| `PaymentRequestStatus` | `CREATED`, `SENT`, `PAID`, `CANCELLED` |
| `PaymentStatus` | `FAILED`, `CAPTURED`, `REFUNDED`, `PARTIALLY_REFUNDED` |
| `InvoiceStatus` | `PENDING`, `CREATED`, `FAILED` |
| `RefundStatus` | `REQUESTED`, `APPROVED`, `REJECTED`, `PROCESSING`, `PROCESSED`, `FAILED` |
| `JobStatus` | `QUEUED`, `RUNNING`, `DONE`, `FAILED` |
| `ReconRunType` | `AUTO`, `MANUAL` |
| `ReconItemStatus` | `OPEN`, `RESOLVED` |
| `FollowUpType` | `CALL`, `WHATSAPP`, `EMAIL`, `VISIT`, `RESEND` |
| `EmailStatus` | `SENT`, `FAILED` |

### `users`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `email` | String | unique |
| `name` | String |  |
| `role` | enum Role |  |
| `password_hash` | String | nullable |
| `active` | Boolean | default true |
| `last_login_at` | timestamptz | nullable |
| `created_at` | timestamptz | default now() |

### `dealers`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `name` | String |  |
| `dealer_code` | String | unique |
| `emails` | String[] |  |
| `gstin` | String | nullable |
| `billing_address` | String | nullable |
| `phone` | String | nullable |
| `city` | String | nullable |
| `state` | String | nullable |
| `pincode` | String | nullable |
| `active` | Boolean | default true |
| `oem_id` | UUID | default dbgenerated("'00000000-0000-4000-8000-000000000001'::uuid") |
| `updated_at` | timestamptz | default now() |

Relations / constraints: `oemId` → `Oem.id`

### `bookings`

| Column | Type | Notes |
|---|---|---|
| `booking_id` | String | PK |
| `customer_name` | String | nullable |
| `phone` | String | nullable |
| `email` | String | nullable |
| `address` | String | nullable |
| `city` | String | nullable |
| `state` | String | nullable |
| `pincode` | String | nullable |
| `car_model` | String | nullable |
| `remarks` | String | nullable |
| `email_thread_root_message_id` | String | nullable; One email thread per booking (Survey + Kit + all follow-ups). |
| `email_thread_subject` | String | nullable |
| `email_thread_last_message_id` | String | nullable |
| `email_thread_references` | String | nullable; Space-separated Message-IDs, root first, capped to the last ~10. |
| `dealer_id` | UUID |  |
| `oem_id` | UUID | default dbgenerated("'00000000-0000-4000-8000-000000000001'::uuid"); Prepared for multiple OEMs later; always Honda for now. |
| `source` | enum BookingSource | default MANUAL |
| `created_by` | UUID | nullable |
| `created_at` | timestamptz | default now() |
| `updated_at` | timestamptz |  |

Relations / constraints: `dealerId` → `Dealer.id` · `oemId` → `Oem.id` · `createdById` → `User.id`

### `booking_stages`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `booking_id` | String |  |
| `stage` | enum StageType |  |
| `status` | enum StageStatus |  |
| `amount_paise` | bigint |  |
| `gst_rate` | Decimal | default 18 |
| `gst_mode` | enum GstMode | default INCLUSIVE |
| `unlocked_at` | timestamptz | nullable |
| `paid_at` | timestamptz | nullable |

Relations / constraints: `bookingId` → `Booking.bookingId` · Unique: `@@unique([bookingId, stage])`

### `payment_requests`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `booking_stage_id` | UUID |  |
| `channel` | enum PaymentChannel |  |
| `status` | enum PaymentRequestStatus | default CREATED |
| `amount_paise` | bigint |  |
| `created_by` | UUID | nullable |
| `created_at` | timestamptz | default now() |
| `last_sent_at` | timestamptz | nullable |
| `gst_rate` | Decimal | nullable; GST snapshot taken when the request was created. |
| `gst_mode` | enum GstMode | nullable |
| `taxable_paise` | bigint | nullable |
| `gst_paise` | bigint | nullable |
| `reference_id` | String | unique; nullable |
| `razorpay_link_id` | String | unique; nullable |
| `short_url` | String | nullable |
| `razorpay_qr_id` | String | unique; nullable |
| `qr_image_path` | String | nullable |
| `qr_close_by` | timestamptz | nullable |
| `reissue_count` | Int | default 0 |
| `email_message_id` | String | nullable; Message-ID of the first email; later emails reply in this thread. |
| `email_subject` | String | nullable |
| `send_count` | Int | default 0 |
| `cancelled_by` | UUID | nullable |
| `cancel_reason` | String | nullable |
| `cancel_reason_in_email` | Boolean | default false; The user ticked "include reason in email" when cancelling. |
| `cancelled_at` | timestamptz | nullable |

Relations / constraints: `bookingStageId` → `BookingStage.id` · `createdById` → `User.id` · `cancelledById` → `User.id`

### `audit_logs` — Append-only. The app only inserts rows here; it never updates or deletes them.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `actor_id` | UUID | nullable |
| `actor_role` | enum Role | nullable |
| `action` | String |  |
| `entity_type` | String |  |
| `entity_id` | String | nullable |
| `before` | Json | nullable |
| `after` | Json | nullable |
| `ip` | String | nullable |
| `created_at` | timestamptz | default now() |

### `settings` — Admin-managed key/value settings (amounts, GST). `version` increments on every change.

| Column | Type | Notes |
|---|---|---|
| `key` | String | PK |
| `value` | Json |  |
| `version` | Int | default 1 |
| `updated_by` | UUID | nullable |
| `updated_at` | timestamptz |  |

Relations / constraints: `updatedById` → `User.id`

### `payments`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `payment_request_id` | UUID | nullable |
| `booking_stage_id` | UUID |  |
| `channel` | enum PaymentChannel |  |
| `status` | enum PaymentStatus |  |
| `amount_paise` | bigint |  |
| `razorpay_payment_id` | String | unique |
| `method` | String | nullable |
| `vpa` | String | nullable |
| `error_code` | String | nullable |
| `error_reason` | String | nullable |
| `fee` | bigint | nullable |
| `tax` | bigint | nullable |
| `amount_refunded_paise` | bigint | default 0 |
| `captured_at` | timestamptz | nullable |
| `created_at` | timestamptz | default now() |
| `settlement_id` | String | nullable; Filled by reconciliation from Razorpay's settlement recon report. |

Relations / constraints: `settlementId` → `RazorpaySettlement.id` · `paymentRequestId` → `PaymentRequest.id` · `bookingStageId` → `BookingStage.id`

### `invoices`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `invoice_number` | String | unique |
| `fy` | String |  |
| `seq` | Int |  |
| `booking_stage_id` | UUID |  |
| `payment_id` | UUID | unique |
| `dealer_id` | UUID |  |
| `taxable` | bigint |  |
| `cgst` | bigint | default 0 |
| `sgst` | bigint | default 0 |
| `igst` | bigint | default 0 |
| `total` | bigint |  |
| `zoho_invoice_id` | String | nullable |
| `status` | enum InvoiceStatus | default PENDING |
| `pdf_path` | String | nullable |
| `pdf_sha256` | String | nullable |
| `format_version` | Int | default 1; Invoice number format version used for this invoice (Settings > Invoice number format). |
| `last_error` | String | nullable |
| `created_at` | timestamptz | default now() |
| `updated_at` | timestamptz |  |

Relations / constraints: `bookingStageId` → `BookingStage.id` · `paymentId` → `Payment.id` · `dealerId` → `Dealer.id` · Unique: `@@unique([fy, seq])`

### `invoice_counters` — Gap-free invoice sequence per financial year. Locked with SELECT ... FOR UPDATE.

| Column | Type | Notes |
|---|---|---|
| `fy` | String | PK |
| `last_seq` | Int | default 0 |

### `refunds`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `payment_id` | UUID |  |
| `amount_paise` | bigint |  |
| `reason` | String |  |
| `status` | enum RefundStatus | default REQUESTED |
| `razorpay_refund_id` | String | unique; nullable |
| `requested_by` | UUID |  |
| `approved_by` | UUID | nullable |
| `decision_note` | String | nullable |
| `kit_already_paid` | Boolean | default false; Survey refund raised while the Installation Kit is already paid: the approver is warned. |
| `failure_reason` | String | nullable |
| `created_at` | timestamptz | default now() |
| `decided_at` | timestamptz | nullable |
| `processed_at` | timestamptz | nullable |
| `updated_at` | timestamptz |  |

Relations / constraints: `paymentId` → `Payment.id` · `requestedById` → `User.id` · `approvedById` → `User.id`

### `webhook_events`

| Column | Type | Notes |
|---|---|---|
| `event_id` | String | PK |
| `event` | String |  |
| `payload` | Json |  |
| `signature_valid` | Boolean |  |
| `received_at` | timestamptz | default now() |
| `processed_at` | timestamptz | nullable |
| `error` | String | nullable |

### `jobs`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `type` | String |  |
| `ref_id` | String |  |
| `status` | enum JobStatus | default QUEUED |
| `attempts` | Int | default 0 |
| `next_run_at` | timestamptz | default now() |
| `last_error` | String | nullable |
| `created_at` | timestamptz | default now() |
| `updated_at` | timestamptz |  |

### `email_logs`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `to` | String[] |  |
| `subject` | String |  |
| `template` | String |  |
| `booking_id` | String | nullable |
| `payment_request_id` | UUID | nullable |
| `invoice_id` | UUID | nullable |
| `message_id` | String | nullable |
| `in_reply_to` | String | nullable |
| `attachments` | Json | nullable |
| `warning` | String | nullable |
| `status` | enum EmailStatus |  |
| `attempts` | Int | default 1 |
| `error` | String | nullable |
| `sent_at` | timestamptz | nullable |
| `created_at` | timestamptz | default now() |

### `settings_history`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `key` | String |  |
| `old_value` | Json | nullable |
| `new_value` | Json |  |
| `changed_by` | UUID | nullable |
| `changed_at` | timestamptz | default now() |

Relations / constraints: `changedById` → `User.id`

### `reconciliation_runs`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `type` | enum ReconRunType |  |
| `period_from` | timestamptz |  |
| `period_to` | timestamptz |  |
| `status` | String | default "RUNNING" |
| `matched` | Int | default 0 |
| `mismatched` | Int | default 0 |
| `auto_resolved` | Int | default 0 |
| `error` | String | nullable |
| `run_by` | UUID | nullable |
| `created_at` | timestamptz | default now() |
| `finished_at` | timestamptz | nullable |

Relations / constraints: `runById` → `User.id`

### `reconciliation_items`

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `run_id` | UUID |  |
| `kind` | String |  |
| `booking_id` | String | nullable |
| `razorpay_id` | String | nullable |
| `expected` | Json | nullable |
| `actual` | Json | nullable |
| `status` | enum ReconItemStatus | default OPEN |
| `resolved_by` | UUID | nullable |
| `note` | String | nullable |
| `resolved_at` | timestamptz | nullable |
| `created_at` | timestamptz | default now() |

Relations / constraints: `runId` → `ReconciliationRun.id` · `resolvedById` → `User.id`

### `razorpay_settlements` — Razorpay settlements, synced by reconciliation (used by the settlements report).

| Column | Type | Notes |
|---|---|---|
| `id` | String | PK |
| `amount_paise` | bigint |  |
| `fees_paise` | bigint | default 0 |
| `tax_paise` | bigint | default 0 |
| `utr` | String | nullable |
| `status` | String |  |
| `settled_at` | timestamptz | nullable |
| `fetched_at` | timestamptz | default now() |

### `oems` — Vehicle makers. Only Honda now; the table exists so multi-OEM can be added later.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `name` | String |  |
| `code` | String | unique |
| `invoice_client_code` | String |  |
| `active` | Boolean | default true |

### `dealer_imports` — One dealer-master upload (Settings > Dealer master).

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `file_name` | String |  |
| `added` | Int | default 0 |
| `updated` | Int | default 0 |
| `deactivated` | Int | default 0 |
| `rejected` | Int | default 0 |
| `deactivate_missing` | Boolean | default false |
| `rejected_rows` | Json | nullable |
| `uploaded_by` | UUID |  |
| `created_at` | timestamptz | default now() |

Relations / constraints: `uploadedById` → `User.id`

### `follow_ups` — Dealer follow-ups for unpaid requests. RESEND rows are written automatically on every resend.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID | PK; default uuid() |
| `dealer_id` | UUID |  |
| `booking_id` | String | nullable |
| `payment_request_id` | UUID | nullable |
| `type` | enum FollowUpType |  |
| `note` | String | nullable |
| `next_follow_up_date` | date | nullable |
| `created_by` | UUID | nullable |
| `created_at` | timestamptz | default now() |

Relations / constraints: `dealerId` → `Dealer.id` · `bookingId` → `Booking.bookingId` · `paymentRequestId` → `PaymentRequest.id` · `createdById` → `User.id`


---

## 9. Open questions for the Flutter app plan

These are **not decided yet**. The planning conversation should answer them.

1. **Users and login:** who uses the app (Tata Power technicians, supervisors, BrightBlu staff)? Does it use Firebase Auth (planned for the web app too)? Which new role(s), e.g. `TATA_POWER_TECHNICIAN`?
2. **What a technician may see:** only bookings assigned to them / their region, or any booking by ID? Which customer details can they see (phone, address)?
3. **Readiness rule:** can commissioning start only when the kit stage is `INITIATE_INSTALLATION`? What happens if a refund later re-locks the kit?
4. **Commissioning data:** which fields are needed (charger serial, installation date, photos, earthing/load readings, customer sign-off, OTP)? Must anything be written back to the booking or shown in the web app?
5. **New statuses:** does the booking need statuses after `INITIATE_INSTALLATION` (e.g. scheduled, installed, commissioned, failed/revisit)?
6. **Offline use:** do technicians need to work without network on site and sync later?
7. **API shape:** new endpoints in this API (shared auth, audit, validation), or a separate backend on the same DB? (Using this API keeps one set of business rules and the audit trail in one place.)
8. **Files:** where to store photos/signatures, and the size/retention rules.
9. **Tata Power CRM:** the CRM may push bookings into this system (`source = API`). Should the commissioning app and the CRM integration share an identity or API client?
10. **Notifications:** should dealers or customers be emailed when commissioning is done? (Dealer emails currently go into one thread per booking.)

---

## 10. Glossary

| Term | Meaning |
|---|---|
| Booking ID | Honda's booking number for one EV home-charger order |
| Survey | Stage 1: site survey fee |
| Installation Kit (kit) | Stage 2: charger + installation kit fee; unlocked only after the survey is paid |
| Interlock | Backend rule: no kit payment request until the survey is paid |
| Dealer | The Honda dealership that pays and is invoiced (B2B) |
| Paise | 1/100 of a rupee; all money is stored as integer paise |
| IST | Asia/Kolkata time zone, used for all displayed dates |
| Audit log | Append-only record of every write |
