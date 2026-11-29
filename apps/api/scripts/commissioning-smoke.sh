#!/usr/bin/env bash
# Dev smoke test of the full mobile commissioning flow against a running API.
# Writes data: creates a commissioning (and its photos and report) for the booking.
# Usage: MOBILE_APP_KEY=... ./scripts/commissioning-smoke.sh [BOOKING_ID] [API_BASE]
# The API must run with JOBS_ENABLED=true so the worker builds the report.
set -euo pipefail

BOOKING="${1:-HND-2026-0001}"
API="${2:-http://localhost:4000}/api/v1/mobile/commissioning"
: "${MOBILE_APP_KEY:?Set MOBILE_APP_KEY}"
DEVICE="${DEVICE_ID:-6f1c2a9e-1111-4a2b-8c3d-000000000001}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

H=(-H "X-App-Key: $MOBILE_APP_KEY" -H "X-Device-Id: $DEVICE" -H "X-App-Version: 1.0.0" -H "X-Engineer-Name: Ravi Kumar" -H "X-Engineer-Mobile: 9876543210")
json() { python3 -c "import sys, json; print(json.load(sys.stdin)$1)"; }

# 1x1 JPEG test photo.
python3 -c "import base64, sys; open(sys.argv[1], 'wb').write(base64.b64decode('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='))" "$TMP/p.jpg"
SHA="$(shasum -a 256 "$TMP/p.jpg" | cut -d' ' -f1)"

echo "1. start"
ID="$(curl -sf "${H[@]}" -H 'Content-Type: application/json' -X POST "$API" -d "{\"bookingId\":\"$BOOKING\",\"clientId\":\"smoke-$(date +%s)\"}" | json "['id']")"
echo "   id=$ID"

echo "2. patch"
curl -sf "${H[@]}" -H 'Content-Type: application/json' -X PATCH "$API/$ID" -d '{
  "chargerId":"CHG-SMOKE-1","chargerSerial":"JH7SMOKE0001","serialSource":"BLE","sku":"JH7-HONDA-SP","model":"JOLTHOME7",
  "phase":"SINGLE","firmwareVersion":"1.4.2","voltageL1":231.5,"currentL1":0.2,"chargerState":"Available",
  "warrantyStartDate":"2026-11-29","neVoltage":0.8,"wifiEnabled":false,"rfidCards":["RF-1"],"gpsLat":12.9716,"gpsLng":77.5946}' > /dev/null
echo "   ok"

echo "3. photos"
for T in EARTHING_PIT SERIAL_PLATE CHARGER_FRONT INPUT_TERMINAL; do
  curl -sf "${H[@]}" -X POST "$API/$ID/photos" -F "type=$T" -F "sha256=$SHA" -F "capturedAt=2026-11-29T10:00:00+05:30" \
    -F "gpsLat=12.9716" -F "gpsLng=77.5946" -F "gpsAccuracyM=5" -F "file=@$TMP/p.jpg;type=image/jpeg" > /dev/null
  echo "   $T ok"
done

echo "4. submit"
curl -sf "${H[@]}" -X POST "$API/$ID/submit"; echo

echo "5-6. wait for the worker, then status"
for _ in $(seq 1 30); do
  STATUS="$(curl -sf "${H[@]}" "$API/$ID" | json "['status']")"
  [ "$STATUS" = "COMPLETED" ] || [ "$STATUS" = "FAILED" ] && break
  sleep 1
done
curl -sf "${H[@]}" "$API/$ID"; echo

echo "7. report.pdf"
curl -sf "${H[@]}" -OJ --output-dir "$TMP" "$API/$ID/report.pdf"
ls "$TMP"/*.pdf
head -c 5 "$TMP"/*.pdf; echo
cp "$TMP"/*.pdf "./${BOOKING//\//-}_commissioning_report.pdf"
echo "Saved ./${BOOKING//\//-}_commissioning_report.pdf"
