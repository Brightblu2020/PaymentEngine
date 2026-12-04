# Commissioning data audit (Payment Engine)

Date: 04 Dec 2026. Read-only audit of how the Jolt Install Partner app's commissioning data is stored, plus the
case-insensitive Booking ID check (Part B).

## 1. Summary

**Yes, mostly.** Every commissioning is a row in `commissionings` linked to the booking by a foreign key
(`commissionings.booking_id` → `bookings.id`, the booking's uuid; the app sends the OEM booking ID, the BK- reference
or, since 04 Dec, the Tata Power case ID, and the server resolves it). Charger readings, serial, SKU, N-E voltage,
warranty date, engineer name and mobile, device, GPS, checks, photos (files on disk + metadata) and the server-made
report PDF are all saved, and every write is in `audit_logs`. Not saved today: the **engineer's company**, **customer
details typed by the engineer**, and a full **site location** (only lat/lng on the record; accuracy and time only on
photos; no address). A half-done draft on another phone **blocks** a new start (`IN_PROGRESS_ELSEWHERE`) until staff
release it. The local dev DB has no commissionings yet (0 rows), so nothing could be checked on real data.

## 2. Schema: what exists vs what the app needs

All three tables are in `schema.prisma` and in applied migrations (`20261129100000_commissioning`,
`20261130100000_commissioning_skus_barcode`; the FK moved from the text booking ID to `bookings.id` in
`20261202100000_multi_oem_phase1`).

| Table | Columns | Notes |
|---|---|---|
| `commissionings` | id, client_id (unique, idempotency), booking_id (uuid FK → bookings.id, on delete restrict), status (DRAFT / SUBMITTED / COMPLETED / FAILED / CANCELLED), engineer_name, engineer_mobile, device_id, app_version, charger_ble_name, charger_id, charger_serial, serial_source (BLE / MANUAL / BARCODE), sku, model, phase, firmware_version, charge_box_firmware, voltage_l1..l3, current_l1..l3, charger_state, error_code, warranty_start_date, wifi_enabled, wifi_ssid, network_type, rfid_cards (text[]), ne_voltage, raw_readings (json), checks (json), gps_lat, gps_lng, report_number (unique), report_pdf_path, report_sha256, failure_reason, started_at, submitted_at, completed_at, created_at, updated_at | Partial unique index: one DRAFT / SUBMITTED / COMPLETED per booking. Indexes on booking_id, charger_serial, device_id. |
| `commissioning_photos` | id, commissioning_id (FK, cascade), type (EARTHING_PIT / INPUT_TERMINAL / SERIAL_PLATE / CHARGER_FRONT / OTHER), file_path, sha256, size_bytes, mime, captured_at, gps_lat, gps_lng, gps_accuracy_m, uploaded_at | One photo per type (a re-upload replaces it), up to 5 OTHER photos. |
| `commissioning_counters` | fy (PK), last_seq | Report numbers per financial year. |

- The booking key: there is no `bookings.booking_id` column any more. Bookings have `id` (uuid, all FKs),
  `public_id` (BK-YY-NNNNNN) and `oem_booking_id` (the OEM's ID, unique per OEM).
- **Case ID:** `bookings.case_id` exists since 03 Dec 2026 (Tata Power partner API, unique per OEM). Nothing
  commissioning-specific holds a case ID; the mobile lookup accepts it.

## 3. Fields saved

| Field the app captures | Stored? | Column |
|---|---|---|
| Charger ID | Yes | `charger_id` (+ `charger_ble_name`) |
| Firmware | Yes | `firmware_version`, `charge_box_firmware` |
| Voltage | Yes | `voltage_l1..l3` |
| Current | Yes | `current_l1..l3` |
| Charger state | Yes | `charger_state`, `error_code` |
| Wi-Fi | Yes | `wifi_enabled`, `wifi_ssid`, `network_type` |
| RFID cards | Yes | `rfid_cards` (text[], max 20) |
| Charger serial + source | Yes | `charger_serial`, `serial_source` |
| SKU | Yes | `sku` (+ `model`, `phase`) |
| N-E value | Yes | `ne_voltage` |
| Warranty start date | Yes | `warranty_start_date` |
| Engineer name / mobile | Yes | `engineer_name`, `engineer_mobile` (from headers at start) |
| Engineer company | **No** | – |
| Device ID | Yes | `device_id`, `app_version` |
| Photos (file + metadata) | Yes | `commissioning_photos.*` |
| GPS / site location | **Partly** | `gps_lat`, `gps_lng` on the record; accuracy and time only per photo; no address, no Maps link |
| Customer details entered by the engineer | **No** | – (the report reads them from `bookings`) |
| Checks | Yes | `checks` (json, built by the server at submit) |
| Report number | Yes | `report_number` |
| Report PDF path | Yes | `report_pdf_path`, `report_sha256` |
| Status and timestamps | Yes | `status`, `failure_reason`, `started_at`, `submitted_at`, `completed_at`, `created_at`, `updated_at` |
| Raw readings | Yes | `raw_readings` (json) |

## 4. Endpoints found

Mobile (`/api/v1/mobile/commissioning`, `X-App-Key` + device and engineer headers, rate limited):

| Route | Saves | Linked to booking |
|---|---|---|
| `GET /config` | nothing (min app version, voltage range, SKUs, photo rules) | – |
| `GET /bookings/:id` | nothing (lookup + readiness) | resolves OEM booking ID, BK- reference or case ID |
| `POST /` | `commissionings` row: client_id, booking_id, engineer, device, app version, started_at (DRAFT) | yes, `booking_id` FK |
| `GET /:id` | nothing (status) | – |
| `PATCH /:id` | readings, serial, SKU, Wi-Fi, RFID, N-E, warranty, GPS (DRAFT only, own device) | via the row |
| `POST /:id/photos` | file on disk + `commissioning_photos` row | via the row |
| `POST /:id/submit` | readiness re-check, validation, `checks`, SUBMITTED, queues the report job | via the row |
| `POST /:id/cancel` | CANCELLED (own draft) | via the row |
| `GET /:id/report.pdf` | nothing (download, own device, COMPLETED only) | – |

Staff (`/api/v1/commissionings`, `bookings.view`): `GET /by-booking/:bookingId`, `GET /:id/photos/:photoId`,
`GET /:id/report.pdf`, `POST /:id/release` (cancels a stuck draft so another engineer can start).

## 5. Files and report generation

- **Photos:** `STORAGE_ROOT/commissioning/<booking uuid>/<commissioning id>/<TYPE>_<uuid>.jpg`. The relative path,
  SHA-256 and size are in `commissioning_photos`. A replaced photo's old file is deleted after commit.
- **Report PDF:** generated **on the server** with **pdfkit** (`services/commissioningReport.ts`) by the jobs-table
  worker, job `COMMISSIONING_REPORT` queued at submit (retries; on giving up the row becomes FAILED with
  `REPORT_FAILED`). Saved at `STORAGE_ROOT/commissioning/<booking uuid>/<id>/report.pdf`; path and SHA-256 on the row;
  report number from `commissioning_counters`. Sections: Booking, Customer, Charger, Readings, Manual entries,
  Warranty, Checks, Photos, Engineer and device.
- `STORAGE_ROOT` = `/var/lib/brightblu-payments` on the server, `./storage` in dev. Files are served only through the
  API.
- **Audit log:** yes. Mobile writes call `mobileAudit()` (`commissioning.start`, `.update`, `.photo_upload`, `.submit`, `.duplicate_serial`,
  `.cancel`, `.fail`) with the device and engineer as the actor; the report job writes `commissioning.complete` /
  `commissioning.fail`; staff release is audited.
- **Web app:** the booking detail page shows a read-only Commissioning panel (`components/commissioning.tsx`):
  status, engineer, readings, serial, checks, photos, report download, "Release draft", and a "Refunded after
  commissioning" warning.

## 6. Data check (local dev DB, read-only)

| Query | Result |
|---|---|
| Commissionings by status | none (0 rows) |
| Bookings with a commissioning | 0 of 52 |
| Commissioning photos | 0 |
| `oem_booking_id` not uppercase | 0 |

The DEV server was not queried (no direct DB access from here).

## 7. Gaps for the upcoming requirements: build plan

1. **(d) Engineer company** (S). Migration: `commissionings.engineer_company text`. Header `X-Engineer-Company`
   (optional at first, required after an app release + `minAppVersion`), saved at start, shown in the panel and the
   PDF. Test: saved and audited.
2. **(a) Customer details from the engineer** (M). Migration: `commissionings.customer_name, customer_phone,
   customer_address, customer_city, customer_state, customer_pincode` (nullable), never copied into `bookings`.
   `PATCH /:id` accepts them (same format rules as bookings); the lookup sends which booking fields are missing.
   Report and panel show "from booking" or "entered by engineer". Phone is PII: mask it for users without
   `customer_pii.view`. Tests: stored on the commissioning only, the booking unchanged.
3. **(b) Site location** (S–M). Migration: `commissionings.gps_accuracy_m, gps_captured_at, site_address`
   (keep `gps_lat/lng`). `PATCH /:id` accepts them; the Maps link is built (`https://maps.google.com/?q=lat,lng`),
   not stored. Report: a Site location block with address, coordinates, accuracy, time and the link. Test: values
   round-trip; the PDF has the link.
4. **(c) Takeover by another engineer**: **done (04 Dec 2026).** `POST /` supersedes a DRAFT from another device, or
   from the same device with another engineer mobile: in one transaction under the booking lock the old row becomes
   CANCELLED with `failure_reason = SUPERSEDED`, then the new DRAFT is created; audit `commissioning.supersede` holds
   the old engineer and device and the new id (`supersededById`, no new column). A SUBMITTED one still blocks
   (`IN_PROGRESS_ELSEWHERE`). The lookup keeps `IN_PROGRESS_ELSEWHERE` and now returns
   `existingCommissioning.startedAt`. The old phone's PATCH, photo upload and submit get `409 NOT_DRAFT` with
   `details.failureReason = SUPERSEDED`. Tests: `test/commissioningTakeover.test.ts`.
5. **(e) Redesigned report PDF** (M–L). Keep pdfkit and the job; replace `renderReportPdf()` with a layout per the
   app's DESIGN.md: header band with logo and report number, a booking/customer/site summary card, readings table,
   photo grid with captions and GPS stamps, checks with colour chips, signature/engineer block, footer with page
   numbers and SHA-256. Bump a `report_version` in the row so old reports stay as they were. Test: renders with and
   without optional data, page count.

Suggested order: 1 → 3 → 2 → 4 → 5 (small schema additions first, then the rule change, then the PDF that shows
it all). Each needs an app release; raise `minAppVersion` only after the phones are updated.

## 8. Part B: case-insensitive Booking ID

Already in place; no code change was needed. The lookup (`normaliseBookingId`) and start (`StartBody`) trim and
uppercase the ID before validation; `resolveBooking()` matches `oem_booking_id` uppercase (an exact, indexed match;
all stored IDs are uppercase: 0 exceptions in the dev DB, and both the staff form and the partner API store them
uppercase). A case ID is matched with Prisma `mode: 'insensitive'` only after the booking ID misses (the
`bookings_case_id_trgm` GIN index covers ILIKE). Added a test: `HND-2026-0001`, `Hnd-2026-0001` and
`" hnd-2026-0001 "` find the same booking, and start resolves it too.

## 9. Risks and odd things

- A draft left on a lost or broken phone no longer blocks: another engineer's start supersedes it (staff "Release draft" stays).
- Engineer name and mobile come from request headers at start; nothing checks that they are a real engineer
  (no login in v1; App Check is planned).
- `serial_source = BLE` remains only for old rows; the app now sends MANUAL or BARCODE.
- The checks are computed at submit and frozen in JSON; a later rule change does not re-check old rows (by design).
- Photos and reports live on the droplet's disk only; there is no backup of `STORAGE_ROOT` yet (Firestore backup
  covers records, not files).
- The DEV server's data was not checked here; run the same read-only counts there before relying on it.
