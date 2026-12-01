# Task: Step 5j – Remove the "Reason" prompt from access control

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, use grep to find "reason" in the access-control code (permission overrides, role defaults, user management) instead of reading files one by one, don't print whole files, keep the final summary short.

## Change
When an Admin changes a user's access, no reason should be asked anywhere in Users & access:
- Permission toggles on a user's Access tab (ALLOW / DENY overrides)
- "Reset to role defaults"
- Editing role default permissions (Roles tab)
- Changing a user's role, OEM restriction or dealer
- Activating, deactivating or inviting users

## What to do
1. **UI:** remove the reason field, dialog and validation from all the actions above. A toggle saves straight away. Keep a confirm dialog only where it already protects against mistakes (Roles tab "affects N users", deactivating a user), without a reason field.
2. **API:** make `reason` optional on these endpoints (accept the request without it, ignore it if sent). Remove the zod `required` rules for reason.
3. **Database:** keep the `reason` column on `user_permission_overrides` but make it nullable (migration). Don't delete existing values.
4. **Audit log:** keep logging every change exactly as now (who, when, before/after). Only the reason goes away.
5. **UI text:** remove "Reason" columns or labels from the Access tab and the override source badges ("Allowed by override" / "Denied by override" stay).

Do NOT change reason fields outside access control (refund requests, cancelling a payment request, reconciliation resolve notes). Leave them as they are.

## Tests
Update the existing tests: overrides, role default changes and user activation succeed without a reason. Audit entries are still created. Guardrails (last admin, org-type allowlist) still work.

## Done when
An Admin can change any user's access and roles with no reason asked anywhere in Users & access, and the audit log still records every change. Update CLAUDE.md if it mentions reasons for access changes. Finish with a SHORT summary.
