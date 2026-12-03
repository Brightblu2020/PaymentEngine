# DEV server (DigitalOcean) and CI/CD

DEV runs on one droplet (`BLUOps-Payment-Engine-Dev`, BLR1, Ubuntu 24.04, 1 GB + 2 GB swap). Every push to the
`dev` branch is typechecked, tested, built in GitHub Actions and deployed there. The server never builds.
How to use it day to day (logins, demo flow, problems): [dev-server-manual.md](dev-server-manual.md).

| What | Where |
|---|---|
| App | `https://<domain>` (`64.227.172.247.sslip.io` until DNS for `dev-payments.brightblu.com` exists) |
| Emails | `https://<domain>/mailpit` (user `bb`, password in `/opt/bb/shared/.mailpit-password`). Nothing leaves the server. |
| Razorpay | test keys; webhook `https://<domain>/api/v1/webhooks/razorpay` |
| Zoho | the personal Zoho test organisation only, never BrightBlu's live org |

Layout on the server: user `bb` (no root; may only restart `bb-api`), releases in `/opt/bb/releases/<sha>`,
`/opt/bb/current` → live release, secrets in `/opt/bb/shared/.env`, files in `/var/lib/brightblu-payments`,
PostgreSQL 16 (owner `bb_owner`, app `bb_app`), Caddy (HTTPS), Mailpit, systemd units `bb-api` and `mailpit`.

## One-time setup (the owner of root access does this)

1. **Firewall** (DigitalOcean → Networking → Firewalls): inbound 22, 80, 443; apply to the droplet.
2. **CI deploy key** on your Mac (separate from your own key):
   `ssh-keygen -t ed25519 -f ~/.ssh/bb_dev_deploy -N "" -C github-actions-dev`
3. **Copy the setup files and run them** (from the repo root):
   ```
   scp deploy/setup-droplet.sh deploy/Caddyfile deploy/env.dev.example root@64.227.172.247:/root/
   ssh root@64.227.172.247 "bash /root/setup-droplet.sh 64.227.172.247.sslip.io \"$(cat ~/.ssh/bb_dev_deploy.pub)\""
   ```
4. **Fill the secrets**: `ssh root@64.227.172.247` then `nano /opt/bb/shared/.env` and replace every `CHANGE_ME`
   (TEST_USER_PASSWORD, Razorpay test keys + webhook secret, Zoho test org values).
5. **GitHub → Settings → Secrets and variables → Actions → New repository secret**:
   - `DEV_SSH_HOST` = `64.227.172.247`
   - `DEV_SSH_KEY` = the whole output of `cat ~/.ssh/bb_dev_deploy` (the private key; only here)
   - `DEV_SSH_KNOWN_HOSTS` = the output of `ssh-keyscan 64.227.172.247`
6. **Push the `dev` branch** → Actions runs "Deploy dev". The first deploy creates all tables.
7. **Demo data** (once, after the first deploy), as root on the server:
   ```
   sudo -u bb bash -c 'cd /opt/bb/current && NODE_ENV=development npm run db:seed -w apps/api'
   ```
   The seed refuses `NODE_ENV=production` (the server's setting), so this one command overrides it.
   With `ZOHO_MODE=test` the seed syncs the dealers to the Zoho test org. Then, as admin in the app: OEM settings →
   Pricing (Zoho items) and Company & GST → Accounting rules (GST18, IGST18, deposit account "Razorpay Clearing").
8. **Razorpay test dashboard** → Webhooks: add the URL above with the events listed in `.env`.

## Every day

- Deploy: merge or push to `dev`. A failed check deploys nothing. A release whose API does not come up is rolled
  back to the previous one automatically.
- Logs: `journalctl -u bb-api -f` (as root). Status: `systemctl status bb-api`.
- Roll back by hand: `ln -sfn /opt/bb/releases/<older sha> /opt/bb/current && systemctl restart bb-api` (migrations
  are not undone).
- Change a secret: edit `/opt/bb/shared/.env`, then `systemctl restart bb-api`.
- Re-running `setup-droplet.sh` is safe: it keeps passwords, `.env` and data.

## Notes

- 1 GB is enough because nothing is built on the server; resize to 2 GB in DigitalOcean if memory gets tight.
- `NODE_ENV=production` on DEV: dev-only tools (webhook simulator) are off; Razorpay test mode is used instead.
- Production will get its own droplet, domain, live keys and BrightBlu's Zoho org after the accounts team review.
