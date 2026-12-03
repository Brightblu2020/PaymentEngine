# BrightBlu Partner API v1 (Tata Power)

Version 1.0, 03 Dec 2026. Live on the DEV environment.

## What it does

Tata Power sends three calls to BrightBlu. BrightBlu never calls Tata Power in this version.

| # | Call | When Tata Power sends it | What BrightBlu does |
|---|---|---|---|
| 1 | Create booking | A case is created for an OEM booking | Stores the booking and emails the dealer the **Survey** payment link |
| 2 | Site readiness | The site survey result is known (OK or NG) | OK: emails the dealer the **Installation Kit** payment link. NG: records it only. |
| 3 | Case status | The case is cancelled | Cancels open payment links (the dealer is told by email) and raises refund requests for stages already paid |

Tata Power refers to a booking by its **case ID**. Calls 2 and 3 use the case ID in the URL.

The answers are acknowledgements. Tata Power does not need to wait for a dealer payment before the survey or
the installation.

## Basics

| Item | Value |
|---|---|
| Base URL (DEV) | `https://64.227.172.247.sslip.io/api/partner/v1` |
| Base URL (production) | Shared later |
| Format | JSON, UTF-8, header `Content-Type: application/json` |
| Authentication | Header `X-API-Key: <key>`. One key per environment, shared over a secure channel. |
| Idempotency | Optional header `Idempotency-Key: <unique id>` (8 to 100 characters: letters, digits, `- _ . :`). Recommended on every POST. |
| Date and time | ISO 8601 with offset, e.g. `2026-12-03T14:11:00+05:30`, or `DD/MM/YYYY hh:mm AM/PM` read as IST, e.g. `3/12/2026 2:11 PM` |
| Date only | `YYYY-MM-DD` or `DD/MM/YYYY` |
| Rate limit | 60 requests per minute per key. Above that: `429` with a `Retry-After` header. |

The key belongs to one OEM (Honda), so the OEM is not sent. A key for several OEMs must send `"oem": "<code>"`
in call 1.

### Check the key

`GET /ping` → `200 {"ok": true, "client": "Tata Power", "time": "..."}`. A wrong key returns `401`.

### Retries

- A timeout, a `5xx` or a `429` is safe to retry. Retry after 1, 5, 15 and 60 minutes.
- Send the **same** `Idempotency-Key` on a retry: BrightBlu returns the first answer again (header
  `Idempotent-Replay: true`) and does nothing twice.
- Without the header, every call is still safe to repeat: the same case is never created twice, a repeated site
  readiness or cancel changes nothing.
- Do not retry other `4xx` answers. Fix the data first.

### Errors

Every error has the same shape:

```json
{ "error": { "code": "UNKNOWN_DEALER", "message": "Dealer code XYZ is not in the dealer master", "details": {} } }
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | A field is missing or badly formatted. `details` lists each field. |
| 400 | `BAD_JSON` | The body is not valid JSON |
| 401 | `UNAUTHORIZED` | Missing, wrong or revoked API key |
| 403 | `CLIENT_SUSPENDED` | The API client is switched off |
| 404 | `CASE_NOT_FOUND` | The case ID was never received in call 1 |
| 409 | see each call | A conflict with data already received |
| 409 | `IDEMPOTENCY_KEY_REUSED` | The same `Idempotency-Key` was used with a different request |
| 409 | `IDEMPOTENCY_IN_PROGRESS` | The first request with this key is still running. Retry shortly. |
| 422 | see each call | The data is valid but cannot be used (unknown dealer or charger) |
| 429 | `RATE_LIMITED` | Too many requests |
| 5xx | `INTERNAL` | BrightBlu side error. Safe to retry. |

## 1. Create booking

`POST /bookings`

| Field | Required | Format | Notes |
|---|---|---|---|
| `case_id` | **yes** | 1 to 40 characters: letters, digits, `- / _ .` | Tata Power case ID. Unique per OEM. Used in calls 2 and 3. |
| `booking_id` | **yes** | 1 to 40 characters: letters, digits, `- / _` | OEM (Honda) booking ID. Unique per OEM. Stored in capitals. |
| `dealer.code` | **yes** | up to 40 characters | Dealer code from the OEM dealer master |
| `charger_model` | **yes** | Charger model code, e.g. `JH07SBB-W-E` | The list of codes is shared separately |
| `expected_delivery_date` | no | Date | Expected car delivery date. Shown to the BrightBlu team. |
| `booked_at` | no | Date and time | When the customer booked |
| `dealer.name` | no | up to 160 characters | For checking only |
| `car_model` | no | up to 120 characters | |
| `customer.name` | no | up to 120 characters | |
| `customer.phone` | no | Indian mobile, 10 digits (`+91` or `0` prefix accepted) | |
| `customer.email` | no | Email | |
| `customer.address` | no | up to 500 characters | |
| `customer.city`, `customer.state` | no | up to 80 characters | |
| `customer.pincode` | no | 6 digits | |
| `remarks` | no | up to 1000 characters | |

Unknown fields are refused (`400`).

### Example

```http
POST /api/partner/v1/bookings
X-API-Key: <key>
Idempotency-Key: 5f0c2c1e-3a4b-4d2e-9c1a-1b2c3d4e5f60
Content-Type: application/json
```

```json
{
  "case_id": "TP-CASE-778812",
  "booking_id": "HND-2026-0042",
  "booked_at": "2026-12-03T10:15:00+05:30",
  "expected_delivery_date": "2026-12-20",
  "dealer": { "code": "HND-MUM-01", "name": "Arya Motors Mumbai" },
  "car_model": "Honda e:N1",
  "charger_model": "JH07SBB-W-E",
  "customer": {
    "name": "Neha Kulkarni",
    "phone": "9820022233",
    "email": "neha@example.com",
    "address": "Flat 12, Shanti Apartments, FC Road",
    "city": "Pune",
    "state": "Maharashtra",
    "pincode": "411004"
  },
  "remarks": "Customer prefers a weekend survey"
}
```

### Answer

```json
{
  "result": "CREATED",
  "case_id": "TP-CASE-778812",
  "booking_id": "HND-2026-0042",
  "brightblu_id": "BK-26-000123",
  "survey_payment": { "status": "SENT" },
  "received_at": "2026-12-03T10:15:04+05:30"
}
```

`survey_payment.status`: `SENT` (the dealer has the link), `PAID`, `FAILED_QUOTE` or `FAILED_LINK` (BrightBlu
retries), or `NOT_SENT` (BrightBlu will send it). The booking is stored in every case.

| Status | `result` or `code` | When |
|---|---|---|
| `201` | `CREATED` | New booking stored |
| `200` | `ALREADY_EXISTS` | The same case with the same booking ID, dealer and charger was already received. Nothing changes. |
| `409` | `CASE_CONFLICT` | The case was already received with a different booking ID, dealer or charger. `details` shows stored and received values. |
| `409` | `DUPLICATE_BOOKING_ID` | The booking ID already exists under another case |
| `422` | `UNKNOWN_DEALER` | Dealer code not in the dealer master |
| `422` | `DEALER_INACTIVE` | Dealer is switched off |
| `422` | `UNKNOWN_CHARGER_MODEL` | Charger model unknown or not enabled for the OEM |
| `422` | `OEM_NOT_ACTIVE` | The OEM takes no new bookings |

## 2. Site readiness

`POST /cases/{case_id}/site-readiness`

`{case_id}` is the case ID from call 1 (URL-encode `/` as `%2F`).

| Field | Required | Format | Notes |
|---|---|---|---|
| `site_readiness_status` | **yes** | `OK` or `NG` | OK = site ready for installation. NG = not good. |
| `site_readiness_datetime` | **yes** | Date and time | When the readiness was decided |
| `site_readiness_comments` | no | up to 1000 characters | Shown to the BrightBlu team |

### What happens

| Situation | BrightBlu does | `kit_payment.status` |
|---|---|---|
| `OK`, Survey already paid | Emails the dealer the Installation Kit payment link now | `SENT` |
| `OK`, Survey not paid yet | Records it. The Kit link goes out by itself as soon as the Survey is paid. | `WAITING_FOR_SURVEY_PAYMENT` |
| `OK`, Kit link already sent or paid | Nothing new | `SENT` or `PAID` |
| `NG` | Records it only. A later `OK` is welcome. | `NOT_SENT` |

The latest status, date-time and comments are kept. Every call is in the booking history.

### Example

```json
{
  "site_readiness_status": "OK",
  "site_readiness_datetime": "3/12/2026 2:11 PM",
  "site_readiness_comments": "Meter board and earthing ready"
}
```

### Answer

```json
{
  "result": "RECORDED",
  "case_id": "TP-CASE-778812",
  "booking_id": "HND-2026-0042",
  "brightblu_id": "BK-26-000123",
  "site_readiness_status": "OK",
  "kit_payment": { "status": "SENT" },
  "received_at": "2026-12-06T16:40:03+05:30"
}
```

| Status | `result` or `code` | When |
|---|---|---|
| `200` | `RECORDED` | Stored |
| `200` | `ALREADY_RECORDED` | Same status, date-time and comments as the last call |
| `404` | `CASE_NOT_FOUND` | Send call 1 first, then retry |
| `409` | `CASE_CANCELLED` | The case is cancelled |

## 3. Case status (cancel)

`POST /cases/{case_id}/status`

| Field | Required | Format | Notes |
|---|---|---|---|
| `status` | **yes** | `CANCELLED` | The only value in v1 |
| `cancelled_at` | no | Date and time | When the case was cancelled. Default: when received. |
| `reason` | no | up to 500 characters | Included in the email to the dealer |

### What happens

| Situation | BrightBlu does |
|---|---|
| Survey not paid | Cancels the Survey payment link. The dealer gets a "payment link cancelled" email with the reason. |
| Survey paid | Raises a refund request for the Survey payment. The BrightBlu team approves it, then the money goes back to the dealer. |
| Survey paid, Kit link open | Cancels the Kit link (dealer emailed) and raises the Survey refund request |
| Both paid | Refund requests for both |

After a cancel, no new payment link is sent for the booking.

### Example

```json
{ "status": "CANCELLED", "cancelled_at": "2026-12-06T11:00:00+05:30", "reason": "Customer cancelled the car booking" }
```

### Answer

```json
{
  "result": "CANCELLED",
  "case_id": "TP-CASE-778812",
  "booking_id": "HND-2026-0042",
  "brightblu_id": "BK-26-000123",
  "payment_links_cancelled": ["SURVEY"],
  "refunds": [],
  "received_at": "2026-12-06T11:00:02+05:30"
}
```

With a paid Survey, `refunds` is `[{ "stage": "SURVEY", "status": "REFUND_REQUESTED", "amount": 1770 }]`
(amount in rupees).

| Status | `result` or `code` | When |
|---|---|---|
| `200` | `CANCELLED` | Done |
| `200` | `ALREADY_CANCELLED` | The case was already cancelled. Nothing changes. |
| `404` | `CASE_NOT_FOUND` | The case was never received |

## Test on DEV

1. `GET /ping` with your key.
2. Create a booking with a new `case_id` and a dealer code and charger model from the shared lists.
3. Send site readiness `NG`, then `OK`.
4. Cancel another test case.

On DEV, no email reaches a real dealer and payments are in test mode. The Postman collection
`partner-v1.postman_collection.json` has every call ready.

## Open points

1. Dealer codes and charger model codes: lists to be shared and matched before go-live.
2. The IP addresses the calls come from (optional allow-list).
3. Production URL and key: shared after DEV testing.
