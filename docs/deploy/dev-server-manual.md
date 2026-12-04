# DEV server: user manual

How to use the DEV server from start to end: log in, run the full payment flow, deploy new code and fix the
common problems. The one-time server setup is in [dev-server.md](dev-server.md).

## 1. What DEV is

| What | Where | Real or test? |
|---|---|---|
| App | https://64.227.172.247.sslip.io | Test data only |
| Emails | https://64.227.172.247.sslip.io/mailpit | Every email stops here. Nothing reaches a real dealer. |
| Payments | Razorpay **test mode** | No real money moves |
| Accounting | Zoho Books **test organisation** (Intensera) | Never BRIGHTBLU's live Zoho org |
| Code | `dev` branch on GitHub | Every push deploys automatically |

Rules:

- Use only test keys and the Zoho test organisation on DEV.
- Do not enter real customer or dealer data.
- Share passwords and API keys only over a secure channel, never by email or chat.

## 2. Log in

Password for every user below: `TEST_USER_PASSWORD` from the server's `/opt/bb/shared/.env` (ask the server owner).

| Login | Role | Use it to |
|---|---|---|
| admin@brightblu.com | Admin | Settings, OEMs, dealers, users, everything |
| manager@brightblu.com | Manager | Approve refunds, reconciliation |
| operations@brightblu.com | Operations | Bookings, payment requests, refund requests |
| accountant@brightblu.com | Accountant | Invoices, Accounts, Settlements, Reports |
| oemuser.honda@brightblu.com | OEM user (Honda) | Read-only view of Honda bookings |
| oemuser.hyundai@brightblu.com | OEM user (Hyundai) | Read-only view of Hyundai bookings |
| dealer.dakshinhonda@brightblu.com | Dealer | Dealer portal: pending payments, bulk payment |
| dealer.aaryahonda@brightblu.com | Dealer | Dealer portal |
| dealer.punehyundai@brightblu.com | Dealer | Dealer portal |
| dealer.chennaihyundai@brightblu.com | Dealer | Dealer portal |

Mailpit login: user `bb`, password from `/opt/bb/shared/.mailpit-password` (ask the server owner).

## 3. Check the setup once

Log in as Admin and check these before a demo. They are already done on the current server.

| Where | What must be set |
|---|---|
| Global settings → Company & GST | GSTIN `27QJHCK8637G1Z7` (the Zoho test org's GSTIN) |
| Company & GST → Accounting rules | CGST + SGST: **GST18 (Tax Group)**. IGST: **IGST18**. Deposit account: **Razorpay Clearing**. |
| Global settings → OEMs → Honda / Hyundai → Pricing | Survey item: **Site survey**. Kit item: **Installation kit**. |
| OEM settings → Dealers | Zoho status **Synced** for every dealer. If not: **Sync with Zoho**. |
| Razorpay test dashboard → Webhooks | URL `https://64.227.172.247.sslip.io/api/v1/webhooks/razorpay`, Active, secret = `RAZORPAY_WEBHOOK_SECRET` in the server `.env` |

## 4. Full payment flow (demo script)

Log in as Admin or Operations.

### Step 1. Create a booking

1. Click **New Booking**.
2. Pick the OEM (Honda), then the dealer and the charger SKU. Only these and the Booking ID are required.
3. Save. The booking opens with Survey **PAUSE** and Installation Kit **LOCKED**.

### Step 2. Send the Survey payment request

1. On the Survey card click **Send payment request** → confirm.
2. The app creates a Zoho **quote**, a Razorpay **payment link**, and sends one email with both.
3. Open Mailpit: the email has the quote PDF and the **Pay** link.

### Step 3. Pay (test mode)

1. Open the link from the Mailpit email.
2. Pay with **UPI** `success@razorpay`, or **Netbanking** → any bank → **Success**.
3. Within a few seconds the Survey shows **PAID**, the stage moves to **INITIATE_SURVEY** and the Kit unlocks.
4. Mailpit gets "payment received" and the receipt with the Zoho **tax invoice** PDF (1 to 2 minutes).

### Step 4. Installation Kit

1. On the Kit card click **Send payment request**. The kit line names the charger SKU.
2. Pay the same way. The stage moves to **INITIATE_INSTALLATION**.

### Step 5. Refund (maker-checker)

1. As **Operations**: on a paid stage click **Request refund** → full amount → reason → submit.
2. As **Manager**: open the same booking → **Approve**. (An Admin can approve only their own request, flagged "Self-approved".)
3. The refund goes to Razorpay. Zoho gets a **credit note**.
4. When Razorpay says processed, Mailpit gets the "refund processed" email with the credit note PDF.

### Step 6. Dealer portal and bulk payment

1. Send a few Survey requests to the same dealer (for example Dakshin Honda).
2. Log in as `dealer.dakshinhonda@brightblu.com`.
3. **Pending payments** → tick several → **Pay selected** → pay in test checkout.
4. Every selected request becomes PAID, each with its own tax invoice.

### Step 7. Where to see the results

| Screen | Shows |
|---|---|
| Dashboard | Today and this month: requests, payments, collected, pending |
| Dealer Dues | Unpaid requests per dealer, ageing, follow-ups |
| Invoices | Tax invoices with PDF; **Retry** if a Zoho step failed |
| Accounts | Every Zoho document by day; click a payment for its full chain |
| Settlements | Razorpay settlements (test mode creates few or none, so this screen may be empty) |
| Reconciliation | Mismatch flags (Admin, Manager) |
| Audit Log | Every change: who, when, before and after |
| Zoho Books test org | The same quotes, invoices, payments and credit notes |

## 5. Deploy new code

1. Commit the change on your feature branch.
2. Push it to `dev`: `git push origin <your-branch>:dev` (or merge into `dev`).
3. GitHub → **Actions** → "Deploy dev": **check** (typecheck and tests, ~5 min), then **deploy** (~3 min).
4. Done when both are green. Open the app and hard-refresh.

If a check fails, nothing is deployed and the old version keeps running. If the new version does not start, the
server switches back to the previous one by itself.

## 6. Server tasks (server owner only, as root)

Log in: `ssh root@64.227.172.247`.

| Task | Command | Changes data? |
|---|---|---|
| API status | `systemctl status bb-api` | No |
| Live API logs | `journalctl -u bb-api -f` (Ctrl+C to stop) | No |
| Change a secret | `nano /opt/bb/shared/.env`, then `systemctl restart bb-api` | Restarts the API (~5 s) |
| Restart the API | `systemctl restart bb-api` | Restarts the API |
| Mailpit password | `cat /opt/bb/shared/.mailpit-password` | No |
| Roll back by hand | `ls -t /opt/bb/releases`, then `ln -sfn /opt/bb/releases/<older> /opt/bb/current && systemctl restart bb-api` | Code only, not the database |
| Disk and memory | `df -h /` and `free -h` | No |

A `.env` change works only after `systemctl restart bb-api`.

## 7. Common problems

| What you see | Why | Fix |
|---|---|---|
| Quote failed, Zoho code 1016 "tax is not allowed" or "taxes have been deleted" | Wrong or deleted Zoho tax in Accounting rules | Pick **GST18 (Tax Group)** and **IGST18**, save, then **Retry** on the request |
| "Dealer not synced with Zoho" | Dealer has no Zoho contact | OEM settings → Dealers → **Sync with Zoho** |
| "No Zoho item" | Pricing has no Zoho item | OEM settings → Pricing → pick the items |
| Paid in Razorpay, app still shows unpaid | Webhook not received or wrong secret | Check the Razorpay webhook (URL, Active, secret). After changing the secret in `.env`, restart the API, then **Resend** the event in Razorpay. The 15-minute poller also catches it. |
| No receipt email after payment | Invoice jobs still running or a Zoho step failed | Wait 2 minutes. Then Invoices → find it → **Retry**. |
| Deploy failed at "Fill the CHANGE_ME values" | A value in the server `.env` is still `CHANGE_ME` | Fill it, then re-run the workflow in GitHub Actions |
| Site shows 502 | The API is down | `systemctl status bb-api` and the logs; restart |
| Site shows 403 | Web files not readable | `chmod 711 /opt/bb /opt/bb/releases` (as root) |

## 8. Partner API (Tata Power)

Draft contract: [docs/api/partner-v1.md](../api/partner-v1.md). When live on DEV, the base URL will be
`https://64.227.172.247.sslip.io/partner/v1` and each partner gets its own API key over a secure channel.
