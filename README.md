# BrightBlu Payment Engine (v0.1)

Internal web app to collect two payments per Honda EV charger booking: **Survey** first, then **Installation Kit** (kit stays locked until the survey is paid).

Step 1 covers the foundation only: test login, roles, database schema, Login and Dashboard screens. Razorpay, Zoho Books, email and Firebase come in later steps.

## Stack

| Part | Tech |
|---|---|
| Web (`apps/web`) | React 18, Vite, TypeScript, Tailwind CSS, React Router |
| API (`apps/api`) | Node.js, Express 5, TypeScript, Zod, Prisma |
| Database | PostgreSQL 16 (docker-compose, host port 5433) |

## Run locally

```bash
cp .env.example .env        # then set JWT_SECRET and TEST_USER_PASSWORD
docker compose up -d        # Postgres + Mailpit (emails: http://localhost:8025)
npm install
npm run db:migrate          # apply Prisma migrations (as the owner, MIGRATION_DATABASE_URL)
npm run db:app-role -w apps/api   # give the bb_app role its password (APP_DB_PASSWORD)
npm run db:seed             # 4 test users, 3 dealers, 15 bookings
npm run dev                 # API on :4000, web on http://localhost:5173
```

Test users (password = `TEST_USER_PASSWORD` from `.env`):

| Email | Role | Sidebar |
|---|---|---|
| admin@brightblu.com | ADMIN | Everything |
| manager@brightblu.com | MANAGER | Everything except Settings |
| operations@brightblu.com | OPERATIONS | Dashboard, Bookings, Invoices, Refunds, Reconciliation, Reports |
| accountant@brightblu.com | ACCOUNTANT | Dashboard, Invoices, Reports |

The role-to-screen map lives in `apps/web/src/lib/nav.ts`.

## Other scripts

| Command | What it does |
|---|---|
| `npm run db:test:prepare -w apps/api` | Creates/migrates the separate test DB (`TEST_DATABASE_URL`, name must end in `_test`). Run once, and after new migrations. |
| `npm test` | API tests (Vitest + supertest). `api.test.ts` mocks Prisma; `bookings.test.ts` uses the test DB and wipes it on every run. |
| `npm run typecheck` | Type-checks both apps. |
| `npm run build` | Builds both apps. |

## API (v1)

| Method | Path | Auth |
|---|---|---|
| POST | `/api/v1/auth/login` | Public, rate limited (10 failed tries / 15 min / IP). Sets an 8h httpOnly cookie. |
| GET | `/api/v1/auth/me` | Signed in |
| POST | `/api/v1/auth/logout` | Signed in |
| GET | `/api/v1/auth/config` | Public. Returns the auth mode for the "TEST LOGIN MODE" label. |
| GET | `/api/v1/dashboard` | Signed in, all roles |
| GET | `/api/v1/audit-logs` | ADMIN, MANAGER |
| GET | `/api/v1/bookings` | ADMIN, MANAGER, OPERATIONS. Paged (20), `q`, `surveyStatus`, `kitStatus`, `dealerId`, `from`, `to`, `page` |
| POST | `/api/v1/bookings` | Same roles. Creates SURVEY=PAUSE + KIT=LOCKED in one transaction. 409 `DUPLICATE_BOOKING` |
| GET / PATCH | `/api/v1/bookings/:id` | Same roles. Detail with stages, GST split, timeline. PATCH edits customer/dealer fields only |
| GET | `/api/v1/bookings/pricing` | Same roles. Current amounts + GST split from settings |
| GET | `/api/v1/dealers?q=` | Same roles. Active dealers |
| GET / POST | `/api/v1/bookings/:id/stages/:stage/requests[/preview]` | ADMIN, MANAGER, OPERATIONS. Send a Razorpay link or UPI QR. 409 `LOCKED` for the kit until the survey is paid |
| POST | `/api/v1/payment-requests/:id/resend` · `/cancel` | Same roles. Resend replies in the same email thread |
| POST | `/api/v1/webhooks/razorpay` | Public, HMAC-signed. Idempotent by event ID |
| GET | `/api/v1/invoices` · `/export.csv` · `/export.pdf` · `/:id/pdf` | All roles incl. ACCOUNTANT |
| POST | `/api/v1/payments/:id/refunds` | ADMIN, MANAGER, OPERATIONS |
| POST | `/api/v1/refunds/:id/approve` · `/reject` · `/retry` | MANAGER only, never own request |
| POST | `/api/v1/razorpay/poll` | ADMIN, MANAGER. Run the missed-webhook poller now |
| POST | `/api/v1/dev/razorpay/simulate` | Dev only (mock mode, not production): signed fake webhook + runs jobs |

## Payments (Step 3)

- `RAZORPAY_MODE=mock` (default) fakes Razorpay: realistic IDs, short URLs, a real QR PNG. Use the **DEV** buttons on Booking Detail / Refunds (or `POST /api/v1/dev/razorpay/simulate`) to fake paid, failed, QR closed and refund events.
- `test` / `live` use the official SDK (`apps/api/src/services/razorpay/real.ts`) and need `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
- After payment, jobs run in the API process: `CREATE_INVOICE` -> `SAVE_PDF` -> `SEND_RECEIPT` (plus a 30-minute "payment received" fallback). Retries: 1, 5, 15, 30, 60 min, then hourly up to 24 h.
- Missed webhooks: in `test`/`live` mode a poller asks Razorpay for every open link/QR at start-up and every 15 minutes, and applies captured payments through the same code as the webhook (`services/poller.ts`).
- Invoice numbers: `BB/HD/{FY}/{SEQ:4}`, FY April-March in IST, gap-free counter per FY.
- Files (QR images, PDFs) live under `STORAGE_ROOT` (`./storage` in dev) and are served only through the API.

## Step 5: reconciliation, audit log, reports, settings

- **Reconciliation** (Admin, Manager): compares Razorpay payments, refunds and settlements with the DB for the last 7 days. It runs nightly at 02:00 IST (`RECON_CRON`) and on "Run now". Missed payments go through the webhook code path and show as auto-resolved. Other mismatches stay OPEN until someone resolves them with a note.
- **Audit log** is append-only in the database. A trigger rejects UPDATE/DELETE for everyone, and the app connects as `bb_app`, which has INSERT/SELECT only on `audit_logs`. Migrations and the seed run as the owner (`MIGRATION_DATABASE_URL`).
- **Reports** (all roles): Collections, Invoice register, Refunds register, Razorpay settlements, Pending follow-up. CSV exports are streamed, UTF-8 with BOM and a totals row. PDFs are made with pdfkit. Every export is audited.
- **Settings** (Admin): amounts and GST (new requests only), invoice number format tokens (format version stored per invoice; the FY sequence never resets), email templates with a test send, and the read source (disabled until Step 6). Every save writes `settings_history` and an audit entry.
- **Zoho** (Step 4) is parked behind `ZohoClient`. `ZOHO_MODE=mock` keeps invoices local with a placeholder PDF.

## Step 5b: optional details, dealer master, search, refund from booking

See CLAUDE.md ("Bookings, dealers, search"). Dealer master endpoints live under `/api/v1/dealer-master` (Admin only; uploads are base64 JSON up to about 5 MB). Search is `GET /api/v1/search?q=`.

Dev note: `tsx` is pinned to 4.20.6. 4.19.x cannot load newer `ljharb` packages (e.g. `async-function`, `generator-function`) that exceljs pulls in, and the API crashes at start-up.

## Design notes

- **Auth is behind an interface.** `apps/api/src/auth/types.ts` defines `AuthProvider` (`login`, `verify`, `getUser`). `testProvider.ts` uses email + bcrypt against Postgres. A Firebase provider plugs in via `getAuthProvider()` in `auth/index.ts`; routes, middleware and UI stay the same.
- **Money** is stored as integer paise (`BIGINT`). The UI formats it Indian style (`₹1,18,000`). Dates show as `DD MMM YYYY` in IST.
- **Audit log** is insert-only. Logins, logouts, booking create, stage create and booking edits (before/after) are written.
- **Interlock**: `canRequestPayment()` in `apps/api/src/services/interlock.ts` is the only place that decides if a payment request is allowed. Kit needs a paid survey.
- **Settings**: `settings` table holds `survey_amount_paise`, `kit_amount_paise`, `gst_rate`, `gst_mode`. New bookings copy them onto their stages.
- **Stage status**: Survey goes `PAUSE` → `INITIATE_SURVEY` (paid). Kit goes `LOCKED` → `KIT_PAYMENT_PENDING` (unlocked) → `INITIATE_INSTALLATION` (paid).
- **Design**: Stitch exports are in `design/stitch/`. Tokens are in `apps/web/tailwind.config.js`; shared components in `apps/web/src/components/ui.tsx`.
- **Backup mode banner** (`<Banner />`) exists but is hidden until a later step.
