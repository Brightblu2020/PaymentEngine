#!/usr/bin/env bash
# Deploys one release on the DEV server, as user "bb" (no root). GitHub Actions uploads the release tarball to
# /opt/bb/incoming/<sha>.tgz and this script next to it, then runs:  bash deploy.sh <sha>
#
# Steps: unpack into /opt/bb/releases/<sha> → npm ci (no build on the server) → migrations (owner role) →
# switch /opt/bb/current → restart bb-api → health check. If the API does not come up, the previous release is
# switched back and restarted. Keeps the last 5 releases.
set -euo pipefail

SHA="${1:?usage: deploy.sh <sha>}"
BASE=/opt/bb
REL="$BASE/releases/$SHA"
TGZ="$BASE/incoming/$SHA.tgz"
PREV="$(readlink -f "$BASE/current" 2>/dev/null || true)"

[ -f "$TGZ" ] || { echo "Missing $TGZ"; exit 1; }
# Only real values count (comment lines mention CHANGE_ME too).
if grep -nE '^[A-Z_]+=.*CHANGE_ME' "$BASE/shared/.env"; then
  echo "Fill the CHANGE_ME values above in $BASE/shared/.env first."; exit 1
fi

echo "== unpack $SHA"
rm -rf "$REL" && mkdir -p "$REL"
tar -xzf "$TGZ" -C "$REL"
ln -sfn "$BASE/shared/.env" "$REL/.env"

echo "== install dependencies"
cd "$REL"
npm ci --no-audit --no-fund --loglevel=error

echo "== migrations"
npm run db:deploy -w apps/api

echo "== switch and restart"
ln -sfn "$REL" "$BASE/current"
sudo /usr/bin/systemctl restart bb-api

echo "== health check"
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4000/api/v1/health >/dev/null; then
    echo "API is up ($SHA)."
    rm -f "$TGZ" "$BASE/incoming/deploy-$SHA.sh"
    ls -1dt "$BASE"/releases/* | tail -n +6 | xargs -r rm -rf
    exit 0
  fi
  sleep 2
done

echo "API did not come up; rolling back to ${PREV:-nothing}."
if [ -n "$PREV" ] && [ -d "$PREV" ]; then
  ln -sfn "$PREV" "$BASE/current"
  sudo /usr/bin/systemctl restart bb-api
fi
exit 1
