# Task: Real SKU list + BARCODE serial source for the mobile commissioning app

## Context
The Jolt Install Partner – Enterprise app (Flutter) now:
- uses a hard-coded list of the **real** SKUs;
- never reads the charger serial over BLE. The engineer types it, or scans the barcode on the charger label.

This backend still has the old placeholder SKUs (`JH7-HONDA-SP`, `JH7-HONDA-SP-W`, `JH11-HONDA-TP`, `JH22-HONDA-TP`).

Today the app's submit fails with **422 `INCOMPLETE` (`sku:unknown`)**, because the server checks the chosen SKU against `commissioning_config.skus`.

Use tokens efficiently: read only the files listed here, and give a short summary at the end.

## 1. The real SKU list (final, use exactly these codes)

| code | label | models |
|---|---|---|
| `DB03SBB` | DB03SBB | `JOLTHOME7`, `JOLT7`, `JOLTHOME11`, `JOLT11` (all models; the mapping isn't confirmed yet, so add a TODO) |
| `JH07SBB-W-E` | Jolt Home 7 kW, Wi-Fi | `JOLTHOME7`, `JOLT7` |
| `JH11SBB-W-E` | Jolt Home 11 kW, Wi-Fi | `JOLTHOME11`, `JOLT11` |

Make these changes:
- `apps/api/src/services/settingsStore.ts`: replace the `skus` in `DEFAULT_COMMISSIONING_CONFIG`. Keep `voltageRange`, `neLimitV`, `photoRules` and `minAppVersion` as they are.
- `apps/api/prisma/migrations/20261129100000_commissioning/migration.sql` also contains the old SKUs, so it probably seeded the `settings` row `key = 'commissioning_config'`.
  - **Don't edit an applied migration.** Add a **new** migration that updates only `value->'skus'` of that row, and bumps `version`.
  - Alternatively, write a script that uses `saveSettings` (it writes `settings_history` + audit).
  - Pick one and tell me which.
  - **Ask me before running it against any database.**
- Update the tests that use the old codes: `apps/api/test/mobileCommissioning.test.ts`, `apps/api/test/commissioningFlow.test.ts`.
- Grep the repo (API + web) for any other old code and replace it.

## 2. `serialSource`: add `BARCODE`
- Today it is `BLE | MANUAL`:
  - the Prisma enum `SerialSource` in `apps/api/prisma/schema.prisma` (column `serial_source`)
  - `UpdateBody` in `apps/api/src/services/commissioningFlow.ts` (`z.enum(['BLE','MANUAL'])`)
  - `apps/web/src/lib/api.ts`
- Add `BARCODE` everywhere, with a Prisma migration for the enum value.
- The app now sends only `MANUAL` (and `BARCODE` once this is live). It never sends `BLE` again. Keep `BLE` in the enum for old rows.
- **Report and checks:**
  - `commissioningReport.ts` prints "read over BLE" for `BLE`. Add clear text for `MANUAL` ("typed from label") and `BARCODE` ("scanned from label").
  - In `commissioningFlow.ts` around line 274 there is a check item "Serial read from charger". Make `MANUAL` and `BARCODE` valid sources, not a failure. Rename the label if it no longer fits.

## 3. Model text: check only, don't change yet
- The app sends the charger model exactly as the charger's BootNotification `chargePointModel` reports it. That may be `JOLTHOME7` or a text like `JOLT HOME 7 kW`. We'll confirm it on a real charger.
- These places compare the model strictly:
  - the SKU check `sku:not_valid_for_model`
  - `is7kWModel` (`/^JOLT(HOME)?7(\b|[-_]|$)/i`)
- Tell me in your summary which model strings would pass and which would fail today, and propose a normalisation (e.g. upper-case, strip spaces and a trailing `KW`). **Don't apply it yet.**

## Done when
- `GET /api/v1/mobile/commissioning/config` returns the 3 real SKUs (after the migration or script runs).
- A PATCH with `serialSource: 'BARCODE'` is accepted.
- A submit with `sku: 'JH07SBB-W-E'` on a `JOLTHOME7` charger passes the SKU check.
- All API tests pass, and typecheck and lint are clean.

## When done
Reply with:
- the files changed (one line each)
- the migration or script, and how to run it
- the model-string findings from section 3
