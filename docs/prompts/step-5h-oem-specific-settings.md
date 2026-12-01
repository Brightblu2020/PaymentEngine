# Task: Step 5h – OEM-specific settings, OEM users, OEM-owned dealers (DB revamp allowed)

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, use grep to find global settings usage, reuse existing components and services, don't print whole files, batch related changes, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components.

## Goal
After Step 5g the engine is multi-OEM, but several things are still global. Make them OEM-specific:

| Area | New rule |
|---|---|
| Email templates | Per OEM |
| Users & access | BrightBlu users + each OEM's own users (and dealer users later) |
| Invoice numbering | Per OEM |
| Dealer master | Per OEM: each OEM owns its own dealers |
| Charger SKUs | Master list stays global. Each OEM selects its SKUs, and only those appear in that OEM's booking dropdown |
| Survey & Kit pricing | Per OEM (no global amounts any more) |

Global only: Company & GST details (BrightBlu's GSTIN, GST rate), Charger SKU master, BrightBlu users, system settings (read source, etc.).

## 0. Data: reset allowed
We are in testing. You may drop and recreate tables and delete test data instead of writing complex migrations. Do this:
- Clean, ordered Prisma migrations for the final schema.
- `npm run db:reset` → migrate + seed from scratch.
- Charger SKUs must survive: re-run the Firestore SKU import (`npm run skus:import-firestore --apply`, or `--file`) as part of the seed, or export/re-import them in the reset script.
- New seed: 2 OEMs (Honda: code HONDA, invoice code HD, ACTIVE; Hyundai: code HYUNDAI, invoice code HY, ACTIVE), each with its own dealers, selected SKUs, pricing, invoice format, email templates and users, plus ~15 bookings per OEM in mixed states.

## 1. Settings structure (UI)
Split Settings into two areas:
- **Global settings** (BrightBlu Admin): Company & GST, Charger SKU master, BrightBlu users, System (read source, etc.), OEMs list (create / unlock / suspend).
- **OEM settings**: pick an OEM, then tabs **Profile · Pricing · Invoice numbering · Email templates · Dealers · Charger SKUs · Users**.
- Creating a new OEM opens a setup wizard with the same steps. The OEM can be unlocked only when Pricing, Invoice numbering, Email templates (default copies are fine), at least 1 dealer and at least 1 SKU are done (reuse the Step 5g checklist).

## 2. Users & access: organisations and roles
Redesign users for three kinds of organisation. Build BrightBlu and OEM users now; the dealer kind is data model only.
- `users`: id (uuid), public_id, email (unique), name, org_type `BRIGHTBLU` / `OEM` / `DEALER`, oem_id (required for OEM and DEALER), dealer_id (required for DEALER), role, active, last_login_at, timestamps.
- Roles:
  - BRIGHTBLU: ADMIN, MANAGER, OPERATIONS, ACCOUNTANT (permissions unchanged, see CLAUDE.md). BrightBlu users can still be limited to some OEMs with `user_oem_access` (default: all OEMs).
  - OEM: **OEM_USER only** for now. Read-only: can view their own OEM's dashboard, bookings, payments, invoices (download PDF), refunds and reports (export). Cannot create bookings, send requests, refund, manage users or change settings.
  - OEM_ADMIN is **on hold**: add it as an enum value only (no screens, no permissions, login returns 403 "role not enabled"), so we can turn it on later without a schema change. Everything an OEM admin would do (creating, editing, deactivating OEM users and managing that OEM's settings) is done by the BrightBlu ADMIN from OEM settings → Users.
  - DEALER: DEALER_USER, reserved for the future OEM-Dealership view. Enum value and model fields only, no screens and no login yet (login returns 403 "not enabled").
- **Data scoping in one place:** build a central access scope (e.g. a Prisma client extension or service-layer helper) that adds `oem_id IN allowed OEMs` to EVERY query for bookings, stages, requests, payments, invoices, refunds, dealers, follow-ups, reports, search and dashboards. BrightBlu users get their allowed OEMs; OEM users get exactly their OEM. No route may query these tables without the scope. Add a test that fails if a new route skips it.
- **UI for OEM users:** the top bar shows their OEM's logo and name with no OEM switcher. The sidebar shows only Dashboard, Bookings (read-only), Invoices, Refunds (read-only) and Reports. No Settings or Users. Hide every action button they can't use, and have the API return 403 anyway.
- **Settings → Users:** in Global, a "BrightBlu users" list (invite, role, OEM restriction, activate/deactivate). In OEM settings → Users, that OEM's users (OEM_USER), managed only by the BrightBlu ADMIN (invite, activate/deactivate). Test-mode login still applies (Firebase later). Seed test users: oemuser.honda@brightblu.com and oemuser.hyundai@brightblu.com (password from TEST_USER_PASSWORD). No OEM_ADMIN users.
- Audit every user and access change.

## 3. Email templates per OEM
- `oem_email_templates`: oem_id, template_key (payment request, payment failed, payment cancelled, payment received, receipt with invoice, refund initiated, refund processed), subject, body, version, updated_by, updated_at. History in settings_history (or an equivalent per-OEM history table).
- Per OEM also: sender display name (e.g. "Honda Home Charging – BrightBlu"), support contact shown in the footer, and an optional logo in the email header. The no-reply address itself stays global.
- When an OEM is created, copy the global default templates into it. Global defaults are only starting copies and are never used to send.
- Keep everything from Step 5d: one thread per booking, placeholders (plus {oem_name}, {oem_booking_id}), the "Keep in thread" subject rule, preview and test email to Mailpit.
- Sending always uses the booking's OEM templates.

## 4. Invoice numbering per OEM
- `oem_invoice_settings`: oem_id, pattern (tokens {BRAND}, {CLIENT}, {FY}, {SEQ:n}, fixed text), version, updated_by, updated_at, with history. Default for a new OEM: `BB/{CLIENT}/{FY}/{SEQ:4}` with {CLIENT} = the OEM's invoice code.
- The counter stays per (oem_id, fy), gap-free, reset on 1 April.
- Validation: ≤16 characters rendered, {SEQ} required, and the pattern must contain either {CLIENT} or fixed text that is unique to this OEM. The rendered numbers of two OEMs must never be able to collide (check against the other OEMs' patterns on save), because all invoices go out under BrightBlu's one GSTIN.
- A change applies to new invoices only (format_version stored on each invoice).

## 5. Dealers owned by each OEM
- Replace the shared dealers + oem_dealers model from Step 5g. Each dealer belongs to exactly one OEM:
  - `dealers`: id, public_id, oem_id (required), dealer_code, name, gstin, billing_address, city, state, pincode, emails, phone, active, timestamps. UNIQUE (oem_id, dealer_code). The same GSTIN may exist under different OEMs as separate rows.
  - Drop `oem_dealers`.
- OEM settings → Dealers: list, add/edit, activate/deactivate, and the dealer master upload (Step 5b rules) for that OEM only. Remove "add existing dealers from other OEMs".
- Bookings, Dealer Dues, follow-ups and invoices use the booking's OEM-owned dealer. The dealer dropdown on New Booking shows only that OEM's active dealers.

## 6. Charger SKUs: global master, selected per OEM
- The SKU master (Step 5f) stays in Global settings.
- OEM settings → Charger SKUs: pick from the master (multi-select with search), activate/deactivate per OEM (`oem_charger_skus`). This is also a step in the new-OEM wizard.
- The New Booking SKU dropdown shows only the selected OEM's active SKUs. Deactivating a SKU in the master hides it for all OEMs.

## 7. Survey & Kit pricing per OEM
- `oem_pricing`: oem_id, survey_amount_paise, kit_amount_paise, gst_mode (INCLUSIVE default / EXCLUSIVE), version, updated_by, updated_at, with history. The GST rate stays global (Company & GST).
- Remove the global survey/kit amount settings. Pricing is required before an OEM can be unlocked.
- Requests keep saving the amount, GST rate and mode at the time they are sent (unchanged rule).

## 8. API and docs
- Update `/docs/api/openapi.yaml` (draft) and `/docs/db/erd.md` for the new schema: users with org_type, OEM-owned dealers, per-OEM pricing, invoice settings and templates.
- Partner API clients (Step 5g tables) stay, with allowed_oem_ids.

## 9. Tests
- The access scope: an OEM user sees only their OEM's data on every list, detail, search, report and dashboard endpoint, and gets 403 or 404 for others. A guard test fails if a route skips the scope.
- OEM users get 403 on all write actions, including user management. Only the BrightBlu ADMIN can create or deactivate OEM users. OEM_ADMIN and DEALER_USER logins are refused ("role not enabled").
- Emails use the booking's OEM templates, sender name and support contact. A new OEM gets copies of the default templates.
- Invoice numbering per OEM: independent counters, and a pattern that could collide with another OEM is rejected on save.
- Dealer codes are unique per OEM, and the same GSTIN under two OEMs is allowed.
- The SKU dropdown is filtered by OEM. Pricing comes from the booking's OEM. An OEM can't be unlocked without pricing.
- `npm run db:reset` produces a working app with both OEMs seeded, and the SKUs are re-imported.

## Done when
Both seeded OEMs work end to end in mock mode with their own pricing, invoice series, email templates, dealers, SKUs and users. An OEM user logs in and sees only their own OEM, read-only. The Admin can create a third OEM through the wizard and unlock it. Update CLAUDE.md (global vs OEM-specific settings, organisations and roles with OEM_ADMIN on hold and its work done by the BrightBlu ADMIN, OEM-owned dealers, central access scope). Finish with a SHORT summary.
