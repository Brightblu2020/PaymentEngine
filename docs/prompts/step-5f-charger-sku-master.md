# Task: Step 5f – Charger SKU master in the same shape as Firestore `charger_master_data`

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, extend the existing charger_skus code from Step 5e (don't rebuild it), don't print whole files, batch related changes, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components.

## Context
Step 5e is done: charger_skus exists, and bookings have a required Charger SKU dropdown.
Our existing Firebase project (HondaBBDbdev) keeps charger master data in Firestore, collection `charger_master_data` (documents such as `DB03SBB`, `J07SBB-W`, `J11SBB-W`). Each document has this shape (sample in `docs/samples/charger_master_data.sample.json`):

```json
{
  "modelName": "JOLT_TEST_MODEL",
  "modelCode": "JTM-001",
  "chargerType": "JOLTHOME",
  "warrantyPeriodInDays": 365,
  "connectorStandard1": "Type 2",
  "connectorType1": "Socket",
  "warrantyDetails": {
    "inclusions": ["Parts", "Labor"],
    "exclusions": ["Physical Damage", "Water Damage"]
  }
}
```

`modelCode` is the actual SKU code. Our charger SKU master must hold exactly this data, entered by the Admin in our app and stored in PostgreSQL.

## 1. Database (Prisma migration on charger_skus)
- Field mapping (keep it in one file, `charger-sku.mapper.ts`, used by the API, the import script and future syncs):

| Firestore field | Column | Type / rule |
|---|---|---|
| modelCode | sku_code | unique, required, uppercase letters, digits and hyphens (e.g. JTM-001, J07SBB-W) |
| modelName | model_name | required, text |
| chargerType | charger_type | required, text (e.g. JOLTHOME) |
| warrantyPeriodInDays | warranty_period_days | required, positive integer |
| connectorStandard1, connectorType1 (2, 3 … if present) | connectors | ordered jsonb array of { standard, type }, at least 1 |
| warrantyDetails.inclusions | warranty_inclusions | ordered text[], may be empty |
| warrantyDetails.exclusions | warranty_exclusions | ordered text[], may be empty |
| (document ID) | firestore_doc_id | nullable, set by the import |

- Replace the Step 5e columns `name`, `description` and `power_kw` with the mapping above (migrate data: name → model_name). Keep `active`, `created_by`, `updated_by` and the timestamps.
- Connectors: Firestore stores numbered fields (`connectorStandard1`, `connectorType1`, `connectorStandard2` …). The mapper converts them to and from the `connectors` array, in order.
- Every change goes to audit_logs (before/after).

## 2. Admin UI: Settings → Charger SKUs (Admin only)
- List: SKU code (modelCode), model name, charger type, connectors (e.g. "Type 2 · Socket"), warranty as days + years ("365 days · 1 year"), number of inclusions and exclusions, active, last updated. Search, plus filters for charger type and active/inactive.
- Add/Edit form:
  - SKU code (modelCode): read-only after creation, because bookings refer to it.
  - Model name.
  - Charger type: combobox with existing values (e.g. JOLTHOME) plus "add new".
  - Warranty period in days, with a helper text in years.
  - Connectors: repeatable rows of Connector standard (combobox, existing values such as "Type 2") and Connector type (combobox, e.g. "Socket"). Add, remove and reorder rows. At least 1 row.
  - Warranty inclusions and exclusions as editable ordered lists: add a line, edit inline, delete, reorder. Each line max 300 characters, no empty lines.
  - A preview panel showing the SKU as it will appear on the booking.
- Deactivate instead of delete when any booking uses the SKU.

## 3. One-time import of existing SKUs from Firestore
- Script `npm run skus:import-firestore` reads all documents in `charger_master_data` using the Firebase Admin SDK (service account path from env `FIREBASE_SERVICE_ACCOUNT_PATH`) and upserts them into charger_skus by sku_code (= modelCode), saving the document ID in firestore_doc_id.
- If a document has no modelCode, or its modelCode is already used by another document, skip it and list it in the report. If the document ID differs from modelCode, import it but show a warning in the report.
- Dry-run by default (prints what would be added, updated or skipped). `--apply` writes. Report the counts.
- READ ONLY on Firestore: never write to, update or delete anything in `charger_master_data` or `chargers`. Those collections are used by our other apps.
- If the service account is not configured, `--file <path>` imports from a JSON export instead: an array of documents, each with an `id` plus the fields above.
- After the import, the seeded placeholder SKU from Step 5e (JOLT-LITE) is removed if no booking uses it. Otherwise it is deactivated.

## 4. Use the SKU data in the app
- Booking form dropdown: shows "modelCode – modelName". Only active SKUs.
- Booking Detail: the Charger card shows the SKU code, model name, charger type, connectors, the warranty (days + years), and expandable Inclusions / Exclusions lists.
- The Kit invoice line description uses "modelName (modelCode)".
- Bookings API (future Tata Power integration): accept `charger_sku` as modelCode. Update `/docs/api/bookings.md` with the SKU fields returned in GET /bookings/:id, using the Firestore field names (modelCode, modelName, chargerType, warrantyPeriodInDays, connectors, warrantyDetails).

## 5. Tests
The mapper converts the sample JSON to columns and back to the identical JSON (round trip), including connectorStandardN/connectorTypeN ↔ connectors. SKU code format and uniqueness. Inclusions, exclusions and connectors keep their order. Empty lines are rejected. warranty_period_days must be a positive integer. The import script handles dry-run, apply, a missing modelCode, a duplicate modelCode and a doc ID ≠ modelCode, and performs no Firestore writes (mock the SDK and assert that only reads are called). A SKU used by a booking cannot be deleted.

## Done when
Admin can add and edit SKUs with all the fields above, existing Firestore SKUs are imported into PostgreSQL, bookings show the SKU details, and tests pass. Update CLAUDE.md (charger SKU fields mirror Firestore charger_master_data with modelCode = SKU code; the app never writes to that collection). Finish with a SHORT summary.
