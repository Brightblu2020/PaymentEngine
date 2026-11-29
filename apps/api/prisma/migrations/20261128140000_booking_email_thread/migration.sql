-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "email_thread_last_message_id" TEXT,
ADD COLUMN     "email_thread_references" TEXT,
ADD COLUMN     "email_thread_root_message_id" TEXT,
ADD COLUMN     "email_thread_subject" TEXT;

-- AlterTable
ALTER TABLE "payment_requests" ADD COLUMN     "cancel_reason_in_email" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "email_logs" ADD COLUMN     "warning" TEXT;


-- One-time backfill: existing bookings continue their earliest email thread.
-- root/subject = first sent email that started a thread; last = latest sent email;
-- references = up to 10 Message-IDs (root first, then the most recent ones).
WITH sent AS (
  SELECT booking_id, message_id, subject, in_reply_to, created_at
  FROM email_logs
  WHERE status = 'SENT' AND booking_id IS NOT NULL AND message_id IS NOT NULL
),
root AS (
  SELECT DISTINCT ON (booking_id) booking_id, message_id, subject
  FROM sent WHERE in_reply_to IS NULL
  ORDER BY booking_id, created_at
),
last AS (
  SELECT DISTINCT ON (booking_id) booking_id, message_id
  FROM sent ORDER BY booking_id, created_at DESC
),
recent AS (
  SELECT booking_id, string_agg(message_id, ' ' ORDER BY created_at) AS ids
  FROM (
    SELECT s.booking_id, s.message_id, s.created_at,
           row_number() OVER (PARTITION BY s.booking_id ORDER BY s.created_at DESC) AS rn
    FROM sent s JOIN root r ON r.booking_id = s.booking_id
    WHERE s.message_id <> r.message_id
  ) x
  WHERE rn <= 9
  GROUP BY booking_id
)
UPDATE "bookings" b
SET "email_thread_root_message_id" = root.message_id,
    "email_thread_subject" = root.subject,
    "email_thread_last_message_id" = last.message_id,
    "email_thread_references" = trim(root.message_id || ' ' || coalesce(recent.ids, ''))
FROM root
JOIN last ON last.booking_id = root.booking_id
LEFT JOIN recent ON recent.booking_id = root.booking_id
WHERE b.booking_id = root.booking_id AND b.email_thread_root_message_id IS NULL;
