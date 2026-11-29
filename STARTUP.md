# Starting the system (local dev)

Use this after a restart or shutdown. Everything runs on your Mac.

| Service | Where |
|---|---|
| Web app | http://localhost:5173 |
| API | http://localhost:4000 (the web app proxies `/api`) |
| Postgres | localhost:5433 (Docker container `bb-payment-engine-db`) |
| Mailpit (dev email inbox) | http://localhost:8025 |

## Quick start (normal day)

Run each step from the project root: `cd ~/Developer/Projects/Web/BBPaymentEngine`

1. **Start Docker Desktop**
   ```bash
   open -a Docker
   ```
   Wait until `docker info` works without an error (about 30 seconds).

2. **Start Postgres and Mailpit**
   ```bash
   docker compose up -d
   ```
   Check: `docker ps` shows `bb-payment-engine-db` (healthy) and `bb-payment-engine-mailpit`.
   Your data is kept in the `bb_pgdata` Docker volume, so nothing is lost on shutdown.

3. **Start the app (API + web)**
   ```bash
   npm run dev
   ```
   Wait for both lines:
   - `[api] API listening on http://localhost:4000 (auth: test, razorpay: test, jobs: true)`
   - `[web] ➜ Local: http://localhost:5173/`

   Keep this terminal open. Press Ctrl+C to stop.

4. **Open the app**: http://localhost:5173. Log in as `admin@`, `manager@`, `operations@` or `accountant@brightblu.com`, with the password in `TEST_USER_PASSWORD` in `.env`.

That is enough for normal work. Steps 5 and 6 are needed only in some cases.

## 5. Razorpay webhooks (only when `RAZORPAY_MODE=test` and you want live webhooks)

Razorpay must reach your laptop over a public HTTPS URL. The quick tunnel gives a **new URL every time it starts**.

1. In a new terminal, start the tunnel and keep it open:
   ```bash
   cloudflared tunnel --url http://localhost:4000
   ```
2. Copy the `https://<random-words>.trycloudflare.com` URL it prints. You can also read it with `curl -s localhost:20241/quicktunnel`.
3. In the Razorpay Dashboard (**Test Mode**) → Settings → Webhooks, edit the webhook URL to:
   `https://<random-words>.trycloudflare.com/api/v1/webhooks/razorpay`
   Leave the secret and the events as they are.
4. Check: `curl https://<random-words>.trycloudflare.com/api/v1/health` returns `{"ok":true}`.

Without the tunnel, payments are still picked up by the 15-minute poller. An Admin or Manager can also run it at once with `POST /api/v1/razorpay/poll`.

## 6. After pulling new code (only when there are new migrations or packages)

```bash
npm install
npm run db:migrate          # runs as the DB owner (MIGRATION_DATABASE_URL)
npm run db:test:prepare -w apps/api
npm test                    # optional: all API tests should pass
```

Before `db:migrate`, you can check that Prisma will not try to drop anything. Run this read-only check; the output must be `-- This is an empty migration.` (or only the new migration's changes):
```bash
cd apps/api
npx prisma migrate diff --from-url "$(grep '^MIGRATION_DATABASE_URL=' ../../.env | cut -d= -f2-)" --to-schema-datamodel prisma/schema.prisma --script
```

## Fresh database (new machine or a wiped Docker volume)

```bash
cp .env.example .env        # then fill JWT_SECRET, TEST_USER_PASSWORD, APP_DB_PASSWORD,
                            # DATABASE_URL (bb_app user), MIGRATION_DATABASE_URL (bb owner), Razorpay keys
docker compose up -d
npm install
npm run db:migrate          # creates tables, the audit-log lock and the bb_app role
npm run db:app-role -w apps/api   # gives bb_app its password from APP_DB_PASSWORD
npm run db:seed             # test users, 3 dealers, 15 demo bookings, settings
npm run db:test:prepare -w apps/api
npm run dev
```

## Stopping

1. Press Ctrl+C in the `npm run dev` terminal (and in the cloudflared terminal, if it is running).
2. Optional: `docker compose stop` stops Postgres and Mailpit. Data stays in the volume.
3. Do **not** run `docker compose down -v`. The `-v` flag deletes the database volume.

## Troubleshooting

| Problem | Fix |
|---|---|
| `Cannot connect to the Docker daemon` | Docker Desktop is not running. Run `open -a Docker` and wait. |
| `port 4000 / 5173 already in use` | An old dev server is still running. Find it with `lsof -iTCP:4000 -sTCP:LISTEN`, stop that process, then run `npm run dev` again. |
| API exits with `Invalid environment variables` | A value in `.env` is missing or wrong. The message names the variable. Compare with `.env.example`. |
| API cannot connect: `password authentication failed for user "bb_app"` | Run `npm run db:app-role -w apps/api` (it sets the bb_app password from `APP_DB_PASSWORD`). |
| `npm run db:migrate` seems stuck | Prisma is waiting for a migration name because the schema and the DB differ. Press Ctrl+C. Do not type a name. Run the read-only diff above to see what differs. |
| API crashes with `SyntaxError: Unexpected string` in `node_modules` | `tsx` is older than 4.20.6. Run `npm install` (the version is pinned in `apps/api/package.json`). |
| Razorpay payment done but the booking did not update | Check that the tunnel is running and the Razorpay webhook URL matches the current tunnel URL. The poller picks it up within 15 minutes anyway. |
| Emails not visible | Open Mailpit at http://localhost:8025. Check that `bb-payment-engine-mailpit` is running in `docker ps`. |
