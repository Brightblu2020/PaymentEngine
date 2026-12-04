# Task: Step 7a – User invites with set-password link, forgot password, rename to "BLUOps Payments Engine"

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse the existing auth module (AuthProvider), users/permissions code, EmailSender and settings, use grep for renames instead of reading files one by one, don't print whole files, batch related changes, keep the final summary short.

## 0. Do NOT touch the Tata Power APIs or their data
Before changing anything, find and list (in your summary) every API route, auth method, request/response shape and DB table/column that is shared with or used by Tata Power: partner routes, api_clients / api_keys / idempotency, booking intake from partners, /docs/api/openapi.yaml, and anything they call. Then:
- Don't change those routes, paths, field names, response formats, status codes or auth.
- Don't add, change, rename or drop anything in the tables/columns they use, and write no data migrations touching them.
- The rename in section 3 must not change any value returned by or stored for those APIs.
If a change below would need to touch any of them, stop and tell me instead.

## 1. Admin adds users → invite email with a set-password link
- **Add user** (Settings → Users, needs settings.users), for every kind of user (BRIGHTBLU, OEM, DEALER):
  - Required: full name, email (unique), mobile number (10-digit Indian), designation, org type, role.
  - OEM user: OEM. Dealer user: OEM + dealer.
  - Optional: their OEM restriction (BRIGHTBLU users) and permission overrides, as today.
  - There is no password field for the Admin.
- Add the columns `phone`, `designation`, `status` (INVITED / ACTIVE / DISABLED), `password_hash` (nullable until set), `password_set_at`, `invited_by`, `invited_at`, `failed_login_count`, `locked_until` and `session_version` to users (only if users is not one of the Tata Power tables from section 0).
- On save: status = INVITED, and send the invite email with a **set-password link**.
- New table `auth_tokens`: id, user_id, type (INVITE / RESET), token_hash (store only a SHA-256 hash, never the token), expires_at, used_at, created_at, created_ip.
  - Token = 32 random bytes, URL-safe.
  - Invite link expires in 72 hours. It is single-use, and issuing a new one invalidates older ones of the same type.
- Link: `${APP_BASE_URL}/set-password?token=…`. The page shows the user's name and email (read-only), then New password + Confirm password, with a strength meter.
- Password rules: at least 10 characters, with at least one letter and one number. Not the same as the email. Hash with bcrypt (cost 12) or argon2id.
- Once the password is set: status = ACTIVE, the token is marked used, the user is signed in or redirected to login (pick one, keep it simple), and an audit log entry is written.
- In the Users list:
  - Status chips: Invited / Active / Disabled, plus "Invite expired" when the latest invite token has expired.
  - Actions: **Resend invite**, **Revoke invite**, **Edit**, **Disable/Enable**.
  - Disabling a user bumps session_version, so their open sessions end on their next request.

## 2. Forgot password
- On the login page, a "Forgot password?" link opens a page with an email field. POST /api/v1/auth/forgot-password always answers with the same message ("If an account exists for this email, you'll receive a reset link"), whether or not the email exists, so it doesn't reveal accounts.
- Only for ACTIVE users: create a RESET token (expires in 60 minutes, single-use) and email the link `${APP_BASE_URL}/reset-password?token=…`.
- The reset page works like the set-password page. On success: the token is used, all other RESET tokens are invalidated, session_version is bumped (all sessions logged out), a "Your password was changed" email is sent, and an audit entry is written.
- Rate limits: forgot-password at most 3 per email per hour and 10 per IP per hour. Login: after 5 failed attempts, lock for 15 minutes (locked_until), with a clear message.
- Invalid, expired or used links show a friendly page with a "Request a new link" button.

## 3. Login and test mode
- AUTH_MODE=password becomes the normal mode: email + password against users.password_hash. Only ACTIVE users can log in, and INVITED users see "Please set your password using the link in your invite email".
- AUTH_MODE=test (dev only) may still seed users with TEST_USER_PASSWORD, but they are seeded as ACTIVE with a proper hash. Refuse AUTH_MODE=test when NODE_ENV=production.
- Keep everything behind the AuthProvider interface so Firebase Auth can still replace it later.

## 4. Emails for invite and reset
- Global templates (not per OEM) in Settings → Email → "Account emails":
  - **Invite**: subject "You're invited to BLUOps Payments Engine"
  - **Reset password**
  - **Password changed**
- Placeholders: {name}, {link}, {expiry_hours} / {expiry_minutes}, {app_name}, {support_contact}.
- Sender: env AUTH_EMAIL_FROM (default: the existing accounts.receivable@brightblu.com sender) with display name "BRIGHTBLU – BLUOps Payments Engine". These are standalone emails, not booking threads.
- Never put tokens in logs, audit entries or error messages. Mailpit in dev.

## 5. Rename: "BLUOps Payments Engine" and "BRIGHTBLU"
- App name everywhere a person sees it: browser title, login page, sidebar/top bar, emails, PDF headers/footers, report exports, README and CLAUDE.md. "BrightBlu Payment Engine" (and similar names) → **BLUOps Payments Engine**.
- Company name in display text: **BrightBlu → BRIGHTBLU** in UI labels, email templates (including the per-OEM templates stored in the DB, via a data migration that changes only template text), PDFs, report headers, seed display names and docs.
- Do NOT change:
  - email addresses or domains (accounts.receivable@brightblu.com, *@brightblu.com logins, URLs)
  - code identifiers, package names, env var names, DB table/column names
  - Zoho data (contact names, item names already in Zoho)
  - Razorpay references
  - anything returned by or stored for the Tata Power APIs (section 0)
- Use grep for "BrightBlu", "Brightblu", "brightblu" and "Payment Engine", and decide case by case: display text changes, identifiers/emails/domains stay. List anything you left unchanged on purpose.
- Add a unit test that fails if "BrightBlu" (mixed case) appears in any UI string, email template or PDF template.

## 6. Tests
- Invite: an email is sent with a valid link, the token is stored hashed, it expires after 72 h, it is single-use, a resend invalidates the old link, and a revoked invite can't be used.
- Set password: rules enforced, status becomes ACTIVE, an INVITED user can't log in before.
- Forgot password: same response for known and unknown emails, a reset only for ACTIVE users, the token expires in 60 min, sessions end after a reset, and the "password changed" email is sent.
- Rate limits and login lockout. A disabled user's session ends.
- Tata Power API contract tests (existing ones, or add snapshot tests of their responses) still pass unchanged.
- No "BrightBlu" in UI/email/PDF strings.

## Done when
The Admin adds a user (any type) with name, mobile, email and designation, the user gets an email, sets their password and logs in. Forgot password works end to end in Mailpit. The app is called "BLUOps Payments Engine" everywhere a person sees it, and the company name shows as BRIGHTBLU. Tata Power APIs and their tables are unchanged. Update CLAUDE.md (app name, auth flow, Tata Power API freeze rule). Finish with a SHORT summary, including the list of Tata Power routes and tables you left untouched.
