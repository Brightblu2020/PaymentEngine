-- Step 7a: company name in display text BrightBlu -> BRIGHTBLU, app name -> BLUOps Payments Engine.
-- Only template text and sender display names change. Email addresses (lowercase brightblu.com), Zoho data,
-- Razorpay references and the partner API (Tata Power) tables are not touched.

CREATE TEMP TABLE _rename_counts (what text, n int);

WITH u AS (
  UPDATE "oem_email_templates"
  SET "subject" = replace(replace("subject", 'BrightBlu Payment Engine', 'BLUOps Payments Engine'), 'BrightBlu', 'BRIGHTBLU'),
      "body" = replace(replace("body", 'BrightBlu Payment Engine', 'BLUOps Payments Engine'), 'BrightBlu', 'BRIGHTBLU'),
      "version" = "version" + 1
  WHERE "subject" LIKE '%BrightBlu%' OR "body" LIKE '%BrightBlu%'
  RETURNING 1
) INSERT INTO _rename_counts SELECT 'oem_email_templates', count(*) FROM u;

WITH u AS (
  UPDATE "oems" SET "email_sender_name" = replace("email_sender_name", 'BrightBlu', 'BRIGHTBLU')
  WHERE "email_sender_name" LIKE '%BrightBlu%'
  RETURNING 1
) INSERT INTO _rename_counts SELECT 'oems.email_sender_name', count(*) FROM u;

-- Default email templates (copied into new OEMs), stored as JSON.
WITH u AS (
  UPDATE "settings"
  SET "value" = replace(replace("value"::text, 'BrightBlu Payment Engine', 'BLUOps Payments Engine'), 'BrightBlu', 'BRIGHTBLU')::jsonb,
      "version" = "version" + 1
  WHERE "key" = 'email_templates' AND "value"::text LIKE '%BrightBlu%'
  RETURNING 1
) INSERT INTO _rename_counts SELECT 'settings.email_templates', count(*) FROM u;

INSERT INTO "audit_logs" ("id", "action", "entity_type", "entity_id", "after")
SELECT gen_random_uuid(), 'DISPLAY_TEXT_RENAMED', 'settings', 'email_templates',
       jsonb_build_object('from', 'BrightBlu', 'to', 'BRIGHTBLU', 'appName', 'BLUOps Payments Engine', 'rows', jsonb_object_agg(what, n))
FROM _rename_counts;

DROP TABLE _rename_counts;
