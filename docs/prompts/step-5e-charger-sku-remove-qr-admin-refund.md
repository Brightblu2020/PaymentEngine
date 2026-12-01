# Task: Step 5e – Charger SKU on bookings, remove UPI QR completely, Admin can approve own refunds

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse existing components and services, use grep to find QR references instead of reading files one by one, don't print whole files, batch related changes, keep the final summary short.

No Stitch design for these changes. Follow the app's existing design language and shared components.

## 1. Charger SKU on bookings
- New master table charger_skus (id, sku_code unique, name, description, power_kw null, active, created_at). Seed one example (e.g. sku_code JOLT-LITE, name "BrightBlu Jolt Lite") and mark it clearly in the seed so we can replace it with the real list.
- Settings → "Charger SKUs" (Admin only): list, add, edit, activate/deactivate (no hard delete if used by a booking). Every change goes to audit_logs.
- bookings gets charger_sku_id (FK). On New Booking and Edit booking, add a "Charger model (SKU)" dropdown directly below Car model, showing active SKUs only. It is REQUIRED, even though the other customer/site fields stay optional (validate in zod and in the UI).
- Show the SKU on: Bookings list (column + filter), Booking Detail header, global search (by sku_code/name), Dealer Dues drill-down, Reports (column + filter in Collections and Invoice register), CSV/PDF exports.
- Installation Kit invoice line description includes the SKU name (Survey invoice unchanged).
- API readiness for Tata Power (not exposed yet): POST /api/v1/bookings accepts charger_sku as sku_code as well as id. Return 422 UNKNOWN_SKU / INACTIVE_SKU with a clear message. Keep the booking payload documented in /docs/api/bookings.md for the future Tata Power integration.
- Migration for existing bookings: set them to the seeded SKU, and list in the summary how many rows were updated.

## 2. Remove UPI QR payments completely
We are still in testing, so remove QR everywhere. Use grep for qr, QR, RAZORPAY_QR, qr_code and upi_qr to find every reference.
- Backend: remove the RAZORPAY_QR channel, QR creation/close in RazorpayClient (mock and real), the qr_code.credited / qr_code.closed webhook handling, the REISSUE_QR job, the QR email templates (QR request, QR re-issued), QR settings, QR storage folder logic, and QR from search (QR ID), reconciliation and reports.
- Payment requests are now Razorpay payment link only (no expiry). Simplify "first payment wins" to the link-only flow: one open link per stage.
- Database migration: delete QR test rows (payment_requests with channel RAZORPAY_QR and their related payments/email_logs/jobs), drop columns razorpay_qr_id, qr_image_path, qr_close_by and reissue_count, and remove RAZORPAY_QR from the channel enum. Keep the channel column with value RAZORPAY_LINK so another channel can be added later.
- Frontend: remove the channel selector from the Send Payment Request panel (always link), remove QR from filters, chips, dashboard tiles, Dealer Dues, Settings → Email, and empty states. No dead UI left behind.
- Delete the files in /var/lib/brightblu-payments/qr (dev: ./storage/qr).
- Remove or update the QR tests, and fix anything that breaks.
- In the final summary, remind me to remove the qr_code.credited and qr_code.closed events from the Razorpay webhook settings.

## 3. Admin can approve their own refund request
- New rule: if an ADMIN raises a refund request, that same Admin can approve it. Managers can still approve any refund except their own (no self-approval for Managers). Ops and Accountant cannot approve.
- Approving your own refund shows a confirm dialog ("You raised this refund. Approve it yourself?"). Save self_approved = true on the refund and in audit_logs, and show a "Self-approved" badge on the refund row and in the booking timeline.
- Update the approve/reject API checks, the "Awaiting my approval" tab (Admin sees their own pending requests there), the stage-card Approve/Reject buttons, and the roles table in CLAUDE.md.

## 4. Tests
SKU required on create, sku_code lookup works, inactive SKU is rejected, Kit invoice line includes the SKU. No QR code path remains (the request API rejects any channel other than RAZORPAY_LINK), the migration runs on seeded data, and the link flow still passes end to end. Admin self-approval is allowed and flagged, Manager self-approval is still blocked, and Ops/Accountant approval gets 403.

## Done when
New/Edit booking has the required Charger SKU dropdown below Car model. QR is gone from code, DB, UI and emails. Admin can approve their own refund with the badge shown. All tests pass. Update CLAUDE.md (Charger SKU rule, link-only payments, refund approval rule). Finish with a SHORT summary, including the Razorpay webhook events to remove.
