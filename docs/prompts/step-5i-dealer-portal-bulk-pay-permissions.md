# Task: Step 5i – Dealer portal with bulk payment + per-user access control

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse existing components, services, the central access scope, RazorpayClient, the job runner and email threading. Don't print whole files, batch related changes, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components. Dealer screens use the same look, with the dealer's OEM logo and name in the top bar.

---

## PART A – Dealer portal

### A1. Dealer users
- Enable the DEALER org type and the DEALER_USER role (reserved in Step 5h). A dealer user belongs to exactly one dealer (and therefore one OEM).
- The BrightBlu ADMIN manages dealer users from OEM settings → Dealers → [dealer] → Users: invite, activate/deactivate. Test-mode login for now (Firebase later).
- Seed: for each seeded OEM, 2 dealers with 1 user each, e.g. dealer.aaryahonda@brightblu.com ("Aarya Honda"), using TEST_USER_PASSWORD. Seed one dealer with ~19 pending requests.
- Extend the central access scope: dealer users see ONLY rows where dealer_id = their dealer (bookings, stages, requests, payments, invoices, refunds, reports, search). A guard test fails if any route skips it.

### A2. Dealer screens (sidebar: Dashboard, Bookings, Pending payments, Payments, Invoices, Refunds, Reports)
- **Dashboard:** total outstanding (₹ and count), split Survey / Kit, ageing (0–7, 8–15, 16–30, 30+ days), paid today and this month, last payment. A "Pay outstanding" button opens Pending payments.
- **Bookings (read-only):** their bookings with OEM booking ID, customer (if filled), SKU, Survey and Kit status. Detail page with stage cards and timeline, no internal-only events (no audit diffs, no internal notes).
- **Pending payments:** every open payment request (SENT, unpaid) for their dealer: booking, stage, amount with GST breakdown, sent date, age. Checkbox per row, "Select all", and a running total "19 selected · ₹19,000". Buttons: "Pay selected" and a "Pay" button per row.
- **Payments:** history of single and bulk payments, with which bookings each covered.
- **Invoices:** view and download PDF, filter by date, booking and stage.
- **Refunds (read-only):** refunds on their payments and their status.
- **Reports:** dealer statement (payments, invoices, refunds, outstanding) by date range, CSV and PDF.
- Dealers cannot create bookings, send or cancel requests, request or approve refunds, or see settings or other dealers.

### A3. Bulk payment (one payment, many requests, separate invoices)
- **Data model:**
  - `payment_batches`: id, public_id, oem_id, dealer_id, created_by_user_id, total_paise, item_count, razorpay_order_id, status (CREATED / PAID / FAILED / EXPIRED / PARTIALLY_APPLIED), expires_at, timestamps.
  - `payment_batch_items`: batch_id, payment_request_id, amount_paise.
  - One Razorpay payment can now cover many requests. Add `payment_allocations` (payment_id, payment_request_id, booking_stage_id, amount_paise), and make invoices, refunds and stage updates work per allocation. A single-link payment simply has one allocation. Migrate existing payments to one allocation each.
- **Flow:**
  1. The dealer selects requests → POST /api/v1/dealer/payment-batches. The server re-checks that each request is still open, belongs to this dealer and has the current amount. It creates a Razorpay **Order** for the total (receipt = batch public_id; notes = dealer and request public_ids) and returns the order for Razorpay Standard Checkout in the browser. Max 100 items per batch.
  2. The dealer pays in Checkout (card, UPI, netbanking). In mock mode, simulate the checkout result.
  3. On `order.paid` / `payment.captured` (signature-verified, idempotent), in one DB transaction: create the payment, then one allocation per item. Each allocated request becomes PAID and each stage moves on (Survey → INITIATE_SURVEY + kit unlocks; Kit → INITIATE_INSTALLATION). Cancel the item's own individual Razorpay link (no cancellation email, same rule as "first payment wins"). Queue CREATE_INVOICE → SAVE_PDF → SEND_RECEIPT **per allocation**.
  4. Result: one invoice per request (each from the booking's OEM series), and each receipt goes in that booking's own email thread. Mailing works as before; there is no combined email.
- **Conflicts:** if an item was already paid by its individual link before the bulk payment captured, don't allocate that item. Its amount is marked EXCESS on the batch (status PARTIALLY_APPLIED), and a refund request is raised automatically for the excess (reason "Already paid via link", needs normal approval). It is also flagged in reconciliation and on the Admin dashboard.
- **Expiry:** an unpaid batch expires after 30 minutes (job). Items are then free to be selected again. While a batch is CREATED, its items show "Payment in progress" in the dealer UI and cannot be added to another batch.
- **Refunds on bulk payments:** refunds stay per request: a partial Razorpay refund on the batch payment, limited to that allocation's unrefunded amount. Multiple partial refunds on one Razorpay payment must work.
- **Internal side:** Booking Detail, Invoices, Dealer Dues and Reports show "Paid via bulk payment BTCH-…" with a link to the batch. Add a Payment batches list (Admin, Manager, Accountant) with its items.
- **Reconciliation:** match Razorpay orders/payments to batches, and allocations to requests. Flag batch total ≠ sum of allocations, and excess not refunded.
- Add `order.paid` to the webhook handler. In the summary, remind me to enable the `order.paid` event in Razorpay webhook settings.
- The Zoho stub records the payment per invoice using the allocation amount (Step 4 will use this).

---

## PART B – Per-user access control (Admin decides what each user can see, access and change)

### B1. Permission model
- `permissions` (key, module, description, allowed_org_types): one catalog, seeded. Keys (extend if needed):
  - dashboard.view
  - bookings.view, bookings.create, bookings.edit
  - customer_pii.view (phone, email, address)
  - requests.send, requests.cancel
  - payments.view
  - batches.view
  - invoices.view, invoices.download, invoices.retry
  - refunds.view, refunds.request, refunds.approve
  - dealer_dues.view, followups.create
  - reconciliation.view, reconciliation.run
  - reports.view, reports.export
  - audit.view
  - settings.company, settings.skus, settings.oems, settings.pricing, settings.invoice_format, settings.email_templates, settings.dealers, settings.users, settings.system
  - dealer_portal.pay (dealer only)
- `role_permissions` (role, permission_key): default permissions per role. Seed them to match today's behaviour (see CLAUDE.md roles table, plus OEM_USER read-only and DEALER_USER portal permissions).
- `user_permission_overrides` (user_id, permission_key, effect ALLOW / DENY, reason, set_by, set_at).
- Effective permissions = role defaults + ALLOW overrides − DENY overrides (DENY wins). OEM/dealer data scope still applies on top: a permission never widens which OEMs or dealers a user can see.
- Guardrails:
  - A permission can only be granted to the org types listed in allowed_org_types (e.g. refunds.approve never to OEM or DEALER users).
  - The system must always keep at least one active BrightBlu ADMIN with settings.users.
  - Admins cannot remove their own settings.users permission.

### B2. Enforcement
- Replace requireRole with `requirePermission('key')` on every API route (keep the role checks only where they express org type). Add a test listing all routes that fails if any route has no permission check.
- GET /api/v1/auth/me returns the effective permissions. The frontend hides menu items, buttons and fields (e.g. masks customer phone/email/address without customer_pii.view) based on them. The API still enforces everything.
- Changes apply on the user's next request (cache effective permissions with a version number that bumps on change).

### B3. Admin UI (Settings → Users & access, needs settings.users)
- User list (BrightBlu, OEM and Dealer users; filter by org type, OEM, dealer and role) → open a user → **Access** tab:
  - A permission matrix grouped by module with toggles. Each row shows its source: "From role", "Allowed by override" or "Denied by override". Changing a toggle requires a reason.
  - "Reset to role defaults".
  - Their OEM restriction (BrightBlu users) or their dealer (Dealer users) shown at the top.
  - A preview of what this user will see: their sidebar items and the main actions they can take.
- **Roles** tab: edit the default permissions per role (with the same guardrails), with a confirmation showing how many users are affected.
- Every change goes to audit_logs (before/after, reason).

---

## C. Tests
- Dealer scope: a dealer user sees only their own dealer's data everywhere; another dealer's booking or invoice returns 404/403.
- Bulk payment: 19 requests → 1 order of the total → on paid, 19 allocations, 19 requests PAID, 19 invoice jobs, 19 receipts each in its own booking thread, and the individual links cancelled.
- Conflict: one item already paid by link → excess recorded and an automatic refund request created.
- An expired batch releases its items. An item can't be in two active batches. A refund on one allocation is limited to that allocation.
- Permissions: a DENY override blocks the action (API 403 + hidden UI), and an ALLOW override grants it. Org-type guardrail rejects refunds.approve for a dealer user. The last-admin guardrail holds. customer_pii.view masking works. The route coverage test passes.

## Done when
In mock mode, Aarya Honda's dealer user logs in, sees only their bookings, selects 19 pending payments (₹19,000), pays once, and gets 19 separate invoices with receipts in each booking's thread. The Admin can open accountant@brightblu.com and turn specific screens and actions on or off, and the change takes effect immediately. Update CLAUDE.md (dealer portal and scope, bulk payment with allocations, permission model replacing fixed role checks). Finish with a SHORT summary, plus the Razorpay webhook event to enable (order.paid).
