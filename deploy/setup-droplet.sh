#!/usr/bin/env bash
# One-time setup of the BrightBlu Payment Engine DEV server (Ubuntu 24.04, run as root, once).
#
#   scp deploy/setup-droplet.sh deploy/Caddyfile deploy/env.dev.example root@<IP>:/root/
#   ssh root@<IP> 'bash /root/setup-droplet.sh <domain> "<CI deploy public key>"'
#
# <domain>: e.g. dev-payments.brightblu.com, or <IP>.sslip.io when DNS is not ready (Caddy gets a real
# HTTPS certificate either way). The CI key is the public half of the key GitHub Actions deploys with.
#
# It installs Node 22, PostgreSQL 16, Caddy and Mailpit, adds 2 GB swap, creates the unprivileged user "bb"
# (deploys and runs the API; may only restart the bb-api service), the database with an owner role and the
# app role bb_app, /opt/bb/shared/.env with generated secrets, systemd units and the firewall.
# Safe to run again: existing passwords, .env and data are kept.
set -euo pipefail

DOMAIN="${1:?usage: setup-droplet.sh <domain> \"<CI deploy public key>\"}"
DEPLOY_PUBKEY="${2:?usage: setup-droplet.sh <domain> \"<CI deploy public key>\"}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
for f in Caddyfile env.dev.example; do [ -f "$HERE/$f" ] || { echo "Missing $HERE/$f (copy it next to this script)."; exit 1; }; done

echo "== swap (2 GB)"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  sysctl -w vm.swappiness=20 >/dev/null && echo 'vm.swappiness=20' > /etc/sysctl.d/99-swap.conf
fi

echo "== packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg ufw postgresql postgresql-contrib debian-keyring debian-archive-keyring apt-transport-https openssl
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
if ! command -v mailpit >/dev/null; then
  curl -fsSL https://github.com/axllent/mailpit/releases/download/v1.21.5/mailpit-linux-amd64.tar.gz | tar -xz -C /usr/local/bin mailpit
fi

echo "== user bb and folders"
id bb >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/bb --shell /bin/bash bb
install -d -o bb -g bb -m 750 /opt/bb/incoming /opt/bb/shared
# Caddy (another user) serves the web build from /opt/bb/current: it may pass through, not list.
install -d -o bb -g bb -m 711 /opt/bb/releases
chmod 711 /opt/bb
install -d -o bb -g bb -m 750 /var/lib/brightblu-payments
install -d -o bb -g bb -m 700 /opt/bb/.ssh
touch /opt/bb/.ssh/authorized_keys
grep -qF "$DEPLOY_PUBKEY" /opt/bb/.ssh/authorized_keys || echo "$DEPLOY_PUBKEY" >> /opt/bb/.ssh/authorized_keys
chown bb:bb /opt/bb/.ssh/authorized_keys && chmod 600 /opt/bb/.ssh/authorized_keys
# bb may restart and check its own service, nothing else.
cat > /etc/sudoers.d/bb-api <<'EOF'
bb ALL=(root) NOPASSWD: /usr/bin/systemctl restart bb-api, /usr/bin/systemctl is-active bb-api, /usr/bin/systemctl status bb-api
EOF
chmod 440 /etc/sudoers.d/bb-api && visudo -cf /etc/sudoers.d/bb-api

echo "== database"
secret() { openssl rand -hex 24; }
OWNER_PW_FILE=/opt/bb/shared/.db-owner-password
APP_PW_FILE=/opt/bb/shared/.db-app-password
[ -f "$OWNER_PW_FILE" ] || secret > "$OWNER_PW_FILE"
[ -f "$APP_PW_FILE" ] || secret > "$APP_PW_FILE"
chown bb:bb "$OWNER_PW_FILE" "$APP_PW_FILE" && chmod 600 "$OWNER_PW_FILE" "$APP_PW_FILE"
OWNER_PW="$(cat "$OWNER_PW_FILE")"
APP_PW="$(cat "$APP_PW_FILE")"
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bb_owner') THEN CREATE ROLE bb_owner LOGIN PASSWORD '$OWNER_PW'; END IF;
  -- The migrations create bb_app (NOLOGIN) and grant it; it logs in with its own password.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bb_app') THEN CREATE ROLE bb_app LOGIN PASSWORD '$APP_PW';
  ELSE ALTER ROLE bb_app LOGIN PASSWORD '$APP_PW'; END IF;
END \$\$;
SQL
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='bb_payment_engine'" | grep -q 1 || sudo -u postgres createdb -O bb_owner bb_payment_engine
sudo -u postgres psql -q -d bb_payment_engine -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;"

echo "== .env (kept if it exists)"
ENV=/opt/bb/shared/.env
if [ ! -f "$ENV" ]; then
  sed -e "s#__DOMAIN__#$DOMAIN#g" \
      -e "s#__OWNER_PW__#$OWNER_PW#g" \
      -e "s#__APP_PW__#$APP_PW#g" \
      -e "s#__JWT_SECRET__#$(secret)$(secret)#g" \
      -e "s#__MOBILE_APP_KEY__#$(secret)#g" \
      "$HERE/env.dev.example" > "$ENV"
  chown bb:bb "$ENV" && chmod 600 "$ENV"
  echo "   created $ENV: fill in TEST_USER_PASSWORD, Razorpay and Zoho values before the first deploy"
fi

echo "== Mailpit (SMTP 127.0.0.1:1025, UI behind Caddy at /mailpit with a password)"
MP_PW_FILE=/opt/bb/shared/.mailpit-password
[ -f "$MP_PW_FILE" ] || openssl rand -base64 18 | tr -d '/+=' > "$MP_PW_FILE"
chown bb:bb "$MP_PW_FILE" && chmod 600 "$MP_PW_FILE"
cat > /etc/systemd/system/mailpit.service <<'EOF'
[Unit]
Description=Mailpit (dev mail catcher: no email leaves this server)
After=network.target
[Service]
User=bb
ExecStart=/usr/local/bin/mailpit --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025 --webroot /mailpit/ --database /opt/bb/shared/mailpit.db
Restart=always
[Install]
WantedBy=multi-user.target
EOF

echo "== API service"
cat > /etc/systemd/system/bb-api.service <<'EOF'
[Unit]
Description=BrightBlu Payment Engine API (dev)
After=network.target postgresql.service
[Service]
User=bb
WorkingDirectory=/opt/bb/current/apps/api
EnvironmentFile=/opt/bb/shared/.env
ExecStart=/usr/bin/node dist/server.js
Restart=always
RestartSec=3
# Leave room for Postgres on a 1 GB droplet.
Environment=NODE_OPTIONS=--max-old-space-size=384
[Install]
WantedBy=multi-user.target
EOF

echo "== Caddy (HTTPS for $DOMAIN)"
MP_HASH="$(caddy hash-password --plaintext "$(cat "$MP_PW_FILE")")"
sed -e "s#__DOMAIN__#$DOMAIN#g" -e "s#__MAILPIT_HASH__#$MP_HASH#g" "$HERE/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

echo "== firewall"
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

systemctl daemon-reload
systemctl enable --now mailpit >/dev/null
systemctl enable bb-api >/dev/null   # starts after the first deploy puts /opt/bb/current in place
systemctl reload caddy || systemctl restart caddy

echo
echo "Done. Next:"
echo "  1. Edit /opt/bb/shared/.env (TEST_USER_PASSWORD, Razorpay test keys, Zoho values)."
echo "  2. Push to the 'dev' branch: GitHub Actions builds, tests and deploys."
echo "  3. App: https://$DOMAIN   Mailpit: https://$DOMAIN/mailpit (user: bb, password in $MP_PW_FILE)"
