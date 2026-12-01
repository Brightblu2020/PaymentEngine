# Task: Step 5g – Multi-OEM support + API-ready database redesign

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, use grep to find Honda-specific code ("Honda", "HONDA", "HD", oem_id defaults) instead of reading files one by one, reuse existing components and services, don't print whole files, batch related changes, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components.

## Goal
Bookings are no longer Honda-specific. The engine supports multiple OEMs (Honda, Hyundai, …). The Admin unlocks new OEMs from Settings, assigns existing dealerships and charger SKUs to them, and everything (bookings, payments, invoices, emails, dashboards, reports) works per OEM. We will also expose this system's APIs to partners (e.g. Tata Power) later, so redesign the database for that now. Do NOT expose public partner APIs yet.

We are still in testing: data migrations may reshape tables, but all existing test data must migrate to Honda without loss.

## 1. OEMs (Settings → OEMs, Admin only)
- Extend the existing `oems` table: id (uuid), public_id (e.g. `oem_honda`), name, code (e.g. HONDA), invoice_client_code (2–4 uppercase letters, unique, e.g. HD, HY), logo (optional, stored on the droplet like other files), status `DRAFT` / `ACTIVE` / `SUSPENDED`, support contact (optional, overrides the global one in emails), created_by, timestamps.
- **Unlock flow:** the Admin creates an OEM in DRAFT, fills in its setup, then clicks **Unlock**. Unlock is allowed only when this checklist passes (show it as a checklist in the UI):
  - invoice client code set and unique
  - Survey and Installation Kit amounts set (see section 4)
  - at least 1 active dealer assigned
  - at least 1 active charger SKU assigned
- ACTIVE = can be used for new bookings. SUSPENDED = no new bookings or payment requests; existing open links and payments still complete, and refunds still work. Suspending needs a confirm dialog with the count of open requests.
- Never delete an OEM that has bookings. Every change goes to audit_logs.

## 2. Dealers across OEMs
- A dealership can work with more than one OEM (same company, same GSTIN). Redesign:
  - `dealers`: one row per dealership (legal entity + outlet): id (uuid), public_id, name, gstin, billing_address, city, state, pincode, emails, phone, active.
  - `oem_dealers`: the link between an OEM and a dealer: id, oem_id, dealer_id, oem_dealer_code (the code that OEM uses), active, timestamps. UNIQUE (oem_id, oem_dealer_code) and UNIQUE (oem_id, dealer_id).
  - Migrate the existing Honda dealers: create a dealer row and an oem_dealers row (Honda, old dealer_code).
- **Settings → OEMs → [OEM] → Dealers:**
  - "Add existing dealers": search all dealers in the system (name, GSTIN, city), multi-select, enter each one's OEM dealer code, add.
  - "Upload dealer master" (the existing upload, now per OEM): it creates dealers that don't exist yet (matched by GSTIN + billing pincode) and links all rows to the selected OEM. The rest of the upload rules stay as in Step 5b.
  - Activate or deactivate a dealer for this OEM only.
- The global Dealers list shows which OEMs each dealer is linked to.

## 3. Charger SKUs per OEM
- Charger SKUs (Step 5f) stay global. Add `oem_charger_skus` (oem_id, charger_sku_id, active), managed under Settings → OEMs → [OEM] → Charger SKUs (pick from the SKU master).
- The New Booking SKU dropdown shows only the SKUs active for the selected OEM.

## 4. Amounts, GST and invoice series per OEM
- Survey amount, Installation Kit amount and GST mode can be set per OEM (Settings → OEMs → [OEM] → Pricing). If not set, the global defaults are used. The GST rate and company GST details stay global.
- Payment requests keep saving the amount, GST rate and mode at the time they are sent (unchanged rule).
- Invoice number: `BB/{CLIENT}/{FY}/{SEQ:4}`, where {CLIENT} = the OEM's invoice_client_code. Keep a separate gap-free counter per (oem_id, fy): `invoice_counters` key becomes (oem_id, fy). Migrate the existing Honda counter so Honda's series continues without a gap or reset.
- The Zoho stub/adapter receives the OEM so the invoice and its line descriptions can include the OEM name.

## 5. Bookings: OEM first, API-ready identifiers
- Redesign the bookings key:
  - `id` uuid primary key (internal, used by all foreign keys)
  - `public_id`, a readable reference for UI/API/emails, e.g. `BK-26-000123` (unique, generated)
  - `oem_id` (required)
  - `oem_booking_id`, the booking ID given by the OEM (e.g. Honda's booking ID). UNIQUE (oem_id, oem_booking_id), so two OEMs can use the same number
  - `source` (MANUAL / API) and `api_client_id` (nullable, see section 7)
  - Migrate all foreign keys (booking_stages, payment_requests, follow_ups, audit references, email thread fields) from the old booking_id to the new uuid. Keep URLs working: routes use public_id, and old links that use the Honda booking ID redirect.
- New Booking: select the OEM first (ACTIVE OEMs only; skip the selector if only one is active), then the dealer (that OEM's active dealers), then the charger SKU (that OEM's SKUs), then the OEM booking ID and the optional customer/site details. The duplicate check is per OEM.
- Razorpay reference_id becomes `<public_id>-<stage>-<n>`, so it is unique across OEMs.

## 6. OEM everywhere in the web app
- **Top bar OEM switcher:** "All OEMs" or one OEM. Remember it per user. It filters Dashboard, Bookings, Invoices, Refunds, Dealer Dues, Reconciliation, Reports and search. Every list also has an OEM column when "All OEMs" is selected.
- Show the OEM name/logo on Booking Detail, the invoice list, Dealer Dues rows and report exports (OEM column + filter).
- **Emails:** add the placeholders {oem_name} and {oem_booking_id}. Templates stay global. The support contact uses the OEM override when set. The email thread rule (one thread per booking) is unchanged.
- **Users and OEM access:** add `user_oem_access` (user_id, oem_id). Default: everyone sees all OEMs. The Admin can restrict a user to specific OEMs (Settings → Users access, Admin only), and the API enforces it on every query. Roles stay as they are (Firebase later).
- Remove every Honda hardcode found with grep. Honda becomes just seed data (code HONDA, invoice_client_code HD, ACTIVE).

## 7. Database groundwork for future partner APIs (do not expose endpoints yet)
- All main resources get a uuid `id` plus a prefixed `public_id` (oem_, dlr_, bk_, prq_, pay_, inv_, rfd_, sku_) that is stable and safe to show in APIs. Never expose sequential internal IDs.
- `api_clients`: id, name (e.g. Tata Power), status, allowed_oem_ids, scopes (e.g. bookings:write, bookings:read), created_by, timestamps.
- `api_keys`: id, api_client_id, key_prefix, key_hash (never store the plain key), last_used_at, expires_at, revoked_at.
- `idempotency_keys`: api_client_id, key, request_hash, response_snapshot, created_at, with a unique constraint on (api_client_id, key). The future POST /bookings from partners must be idempotent.
- `outbound_webhooks` and `outbound_webhook_deliveries`, for notifying partners later (e.g. stage paid): endpoint, secret, events, status, attempts. Tables only, no sending yet.
- Every booking row records which client created it (`source`, `api_client_id`), and audit_logs gets `actor_type` (USER / SYSTEM / API_CLIENT).
- Add `created_at` / `updated_at` / `version` (for optimistic locking and the later Firestore sync) to all main tables if missing.
- Write `/docs/api/openapi.yaml` (draft) for the future partner API: POST /v1/bookings, GET /v1/bookings/{public_id}, GET /v1/bookings?oem=&updated_since=, using public IDs, ISO dates, amounts in paise, Idempotency-Key header, error format { code, message, details }. Draft only, no routes.
- Write `/docs/db/erd.md`: a Mermaid ER diagram of the new schema with one line per table.

## 8. Migration plan (one ordered Prisma migration set + a data migration script)
1. Create the new tables/columns.
2. Backfill: Honda as an OEM, dealers → dealers + oem_dealers, bookings → uuid ids + public_id + oem_booking_id, all foreign keys, invoice_counters keyed by Honda, oem_charger_skus for all existing SKUs → Honda.
3. Switch the foreign keys, then drop the old columns.
4. A verification script that prints the row counts before and after per table, and fails if any booking, payment, invoice or refund lost its link.
Run it on the seeded data and report the result in the summary.

## 9. Tests
- OEM unlock is blocked until the checklist passes. A suspended OEM blocks new bookings and requests, but its existing open links still complete.
- The same OEM booking ID works for two different OEMs. A duplicate within one OEM gets 409.
- Dealer and SKU dropdowns are filtered by OEM. Adding an existing dealer to a second OEM reuses the same dealer row.
- Invoice numbers: BB/HD/26-27/xxxx continues Honda's existing sequence, and a new OEM starts at BB/HY/26-27/0001. The counters are independent and gap-free under concurrency.
- A user restricted to one OEM cannot read another OEM's bookings, invoices or reports (403 or filtered).
- The data migration verification passes on the seeded data.

## Done when
The Admin can create and unlock a second OEM (e.g. Hyundai, code HY), assign existing dealers and SKUs to it, set its prices, and create a booking for it. Survey and kit payments, the invoice (BB/HY/26-27/0001), receipts and refunds all work end to end in mock mode. All existing Honda data still works. Update CLAUDE.md: multi-OEM rules, the new IDs (uuid + public_id, oem_booking_id unique per OEM), invoice series per OEM, user OEM access, and the partner-API groundwork. Finish with a SHORT summary, including the migration verification counts.
