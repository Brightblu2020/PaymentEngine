# Bookings API

Base: `/api/v1`. JSON in, JSON out. Errors: `{ "error": { "code", "message", "details?" } }`.

Today the API is used by the web app (cookie session). The same endpoint will later be used by the
Tata Power CRM integration (`source = API`, auth to be agreed). The payload below is the contract.

## Create a booking

`POST /api/v1/bookings` (roles: Admin, Manager, Operations)

| Field | Required | Format |
|---|---|---|
| `bookingId` | yes | 1–40 chars, letters, digits, `-` `/` `_`. Stored upper-case. Unique. |
| `dealerId` | yes | UUID of an **active** dealer (Settings → Dealer master). |
| `charger_sku` (or `chargerSku`) | yes | Charger model: the SKU's **modelCode** (case-insensitive, e.g. `J07SBB-W`) or its UUID. Must be **active**. Tata Power sends `charger_sku`; the web app sends `chargerSku`. |
| `customerName` | no | ≤120 chars |
| `phone` | no | Indian mobile; `+91 98450 12345`, `098450 12345` and `9845012345` all store as 10 digits |
| `email` | no | valid email |
| `address` | no | ≤500 chars |
| `city`, `state` | no | ≤80 chars |
| `pincode` | no | 6 digits, not starting with 0 |
| `carModel` | no | ≤120 chars |
| `remarks` | no | ≤1000 chars |

Customer and site fields can be added later (`PATCH /api/v1/bookings/{bookingId}`); the booking then shows
"Details incomplete" until they are filled.

### Example

```json
{
  "bookingId": "HND-2026-0042",
  "dealerId": "6b1f1c2e-8a7d-4c1e-9f0a-2d3b4c5d6e7f",
  "charger_sku": "J07SBB-W",
  "customerName": "Neha Kulkarni",
  "phone": "9820022233",
  "city": "Pune",
  "state": "Maharashtra",
  "pincode": "411001",
  "carModel": "Honda Elevate EV"
}
```

`201 Created` → `{ "bookingId": "HND-2026-0042" }`

### Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | A field fails its format, or a required field (`bookingId`, `dealerId`, `charger_sku`) is missing. `details` lists the fields (the SKU field is reported as `chargerSku`). |
| 409 | `DUPLICATE_BOOKING` | `bookingId` already exists. |
| 422 | `INVALID_DEALER` | Dealer does not exist or is inactive. |
| 422 | `UNKNOWN_SKU` | No charger SKU with that modelCode or id. |
| 422 | `INACTIVE_SKU` | The charger SKU exists but is deactivated. |

## Get a booking: charger SKU fields

`GET /api/v1/bookings/{bookingId}` returns `booking.chargerSku` with the same field names as the
Firestore `charger_master_data` documents (connectors as an ordered array instead of numbered fields):

```json
"chargerSku": {
  "id": "1f0c…",
  "active": true,
  "modelCode": "J07SBB-W",
  "modelName": "Jolt Home 7 kW",
  "chargerType": "JOLTHOME",
  "warrantyPeriodInDays": 365,
  "connectors": [{ "standard": "Type 2", "type": "Socket" }],
  "warrantyDetails": { "inclusions": ["Parts", "Labor"], "exclusions": ["Physical Damage", "Water Damage"] }
}
```

## Charger SKUs

`GET /api/v1/charger-skus?active=true&q=&chargerType=` (any signed-in role) lists SKUs with the column names:
`{ "items": [{ "id", "skuCode", "modelName", "chargerType", "warrantyPeriodDays", "connectors", "warrantyInclusions",
"warrantyExclusions", "firestoreDocId", "active", "createdAt", "updatedAt", "bookingCount" }] }`.
Admins manage them in Settings → Charger SKUs. A SKU used by a booking cannot be deleted (409 `SKU_IN_USE`); deactivate it.
The field mapping to Firestore lives in `apps/api/src/services/charger-sku.mapper.ts`.
