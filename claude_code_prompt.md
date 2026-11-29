# Task: Step 5d – One email thread per booking, cancellation & refund emails, editable subjects

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse the existing EmailSender, templates and settings code, don't print whole files, batch related changes, keep the final summary short.

No Stitch design for this. Follow the app's existing design language and shared components.

## 1. One email thread per booking (Survey + Installation Kit + all follow-ups)
- Add to bookings: email_thread_root_message_id, email_thread_subject, email_thread_last_message_id, email_thread_references (text, capped to the last ~10 Message-IDs).
- The first dealer email for a booking (normally the Survey payment request) starts the thread and saves its Message-ID and subject on the booking.
- EVERY later dealer email for that booking replies in the same thread: Survey/Kit requests, resends, QR re-issue, payment failed, payment cancelled, payment received, receipt with invoice, refund emails. Each one sets:
  - In-Reply-To = the thread's last Message-ID
  - References = root + recent IDs
  - Subject = "Re: <thread subject>"
  After sending, update email_thread_last_message_id and the references.
- The Installation Kit request goes in the same thread as Survey, not a new one.
- If the dealer's email address has changed since the thread started, send to the current dealer emails, still in the same thread.
- One-time migration: for existing bookings, set the thread fields from email_logs where possible.

## 2. Cancellation email (same thread)
- When a user cancels a payment request (link cancelled or QR closed in Razorpay), email the dealer in the thread: booking ID, stage, amount, "this link/QR is no longer valid, please do not pay it". Include the reason only if the user ticks "include reason in email" (default off).
- Do NOT send a cancellation email when the engine closes the other channel automatically after a payment (link vs QR, first payment wins). The receipt covers that case. The QR re-issue after 45 days is also not a cancellation; it sends the "new QR" email instead.
- The cancel dialog shows "Dealer will be notified by email". Log the email in email_logs and the booking timeline.

## 3. Refund emails (same thread)
- On refund PROCESSED (from the webhook): email the dealer with booking ID, stage, refunded amount, the original payment amount, Razorpay refund ID, date, and a note on when the money reaches their account (text editable in the template).
- Partial refund: say "partial refund", and include the remaining paid amount.
- Refund FAILED or REJECTED: no dealer email (internal only). The team sees it on the dashboard and the booking.
- Optional template "Refund initiated", sent on approval. Off by default, with a Settings toggle.

## 4. Settings → Email: editable subjects
- Every template has an editable Subject and Body with placeholders: {booking_id}, {dealer_name}, {stage}, {amount}, {gst_breakdown}, {invoice_number}, {payment_link}, {refund_amount}, {refund_id}, {support_contact}, {company_name}, {date}.
- Templates: Payment request (link), Payment request (QR), QR re-issued, Payment failed, Payment cancelled, Payment received (no invoice yet), Receipt with invoice, Refund initiated (optional), Refund processed.
- Threading rule, shown in the UI:
  - The subject of the FIRST email in a booking's thread (Payment request) is fully editable, e.g. "Payment request – Booking {booking_id} – BrightBlu".
  - For in-thread emails the subject defaults to "Re: {thread_subject}". If the Admin changes it, show a warning: "Gmail and Outlook may split this into a new conversation if the subject is different", plus a "Keep in thread (recommended)" switch, on by default.
- Validation: subject required, max 150 characters, unknown placeholders flagged. Live preview with sample data. "Send test email" goes to Mailpit, as a 2-email thread demo. Every change is versioned in settings_history and audit_logs.

## 5. Tests
Kit request email replies to the Survey thread (same root, correct In-Reply-To and References). Manual cancel sends an email; the auto-close after payment doesn't. Refund processed sends the email; refund rejected doesn't. Subject placeholders render. An in-thread subject without "Keep in thread" still sends with a warning logged. All emails are sent from the no-reply address with no Reply-To.

## Done when
In mock mode, one booking's full journey (survey request → survey paid + receipt → kit request → kit cancelled → new kit request → kit paid + receipt → survey refund) shows as ONE thread in Mailpit. Update CLAUDE.md (one thread per booking, cancellation + refund emails, editable subjects with thread rule). Finish with a SHORT summary.