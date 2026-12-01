-- Serial can now be scanned from the charger label. BLE stays for old rows.
ALTER TYPE "SerialSource" ADD VALUE IF NOT EXISTS 'BARCODE';

-- Replace the placeholder SKUs with the real list (old codes are removed).
-- Only `skus` changes; version is bumped and the change goes to settings_history and audit_logs.
-- TODO(sku mapping): DB03SBB is allowed for every model until its mapping is confirmed.
DO $$
DECLARE
  new_skus jsonb := '[{"code":"DB03SBB","label":"DB03SBB","models":["JOLTHOME7","JOLT7","JOLTHOME11","JOLT11"]},{"code":"JH07SBB-W-E","label":"Jolt Home 7 kW, Wi-Fi","models":["JOLTHOME7","JOLT7"]},{"code":"JH11SBB-W-E","label":"Jolt Home 11 kW, Wi-Fi","models":["JOLTHOME11","JOLT11"]}]';
  old_value jsonb;
  next_value jsonb;
BEGIN
  SELECT "value"::jsonb INTO old_value FROM "settings" WHERE "key" = 'commissioning_config' FOR UPDATE;
  IF old_value IS NULL OR old_value -> 'skus' = new_skus THEN
    RETURN; -- no row (the app falls back to defaults) or already up to date
  END IF;
  next_value := jsonb_set(old_value, '{skus}', new_skus);

  UPDATE "settings" SET "value" = next_value, "version" = "version" + 1, "updated_by" = NULL, "updated_at" = now()
  WHERE "key" = 'commissioning_config';

  INSERT INTO "settings_history" ("id", "key", "old_value", "new_value", "changed_by", "changed_at")
  VALUES (gen_random_uuid(), 'commissioning_config', old_value, next_value, NULL, now());

  INSERT INTO "audit_logs" ("id", "actor_id", "actor_role", "action", "entity_type", "entity_id", "before", "after", "ip", "created_at")
  VALUES (gen_random_uuid(), NULL, NULL, 'SETTINGS_UPDATED', 'settings', 'commissioning_config',
          jsonb_build_object('skus', old_value -> 'skus'),
          jsonb_build_object('skus', new_skus, 'actor', jsonb_build_object('type', 'system', 'migration', '20261130100000_commissioning_skus_barcode')),
          NULL, now());
END $$;
