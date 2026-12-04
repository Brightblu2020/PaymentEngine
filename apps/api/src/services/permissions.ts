import type { OrgType, Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/db.js';

/**
 * Per-user access control (Step 5i). One catalog of permissions; each role has default permissions
 * (seeded to match the behaviour before 5i); an Admin can ALLOW or DENY single permissions per user.
 * Effective = role defaults + ALLOW − DENY (DENY wins), limited to the permissions the user's org type may
 * hold. The OEM / dealer data scope still applies on top: a permission never widens which data a user sees.
 */

const B: OrgType[] = ['BRIGHTBLU'];
const BOD: OrgType[] = ['BRIGHTBLU', 'OEM', 'DEALER'];

export const PERMISSIONS = [
  { key: 'dashboard.view', module: 'Dashboard', description: 'See the dashboard', orgTypes: BOD },
  { key: 'bookings.view', module: 'Bookings', description: 'See bookings and their stages', orgTypes: BOD },
  { key: 'bookings.create', module: 'Bookings', description: 'Create bookings', orgTypes: B },
  { key: 'bookings.edit', module: 'Bookings', description: 'Edit bookings, release commissionings', orgTypes: B },
  { key: 'customer_pii.view', module: 'Bookings', description: "See the customer's phone, email and address", orgTypes: BOD },
  { key: 'requests.send', module: 'Payment requests', description: 'Send and resend payment requests', orgTypes: B },
  { key: 'requests.cancel', module: 'Payment requests', description: 'Cancel payment requests', orgTypes: B },
  { key: 'payments.view', module: 'Payments', description: 'See payments', orgTypes: BOD },
  { key: 'batches.view', module: 'Payments', description: 'See dealer bulk payments (payment batches)', orgTypes: B },
  { key: 'dealer_portal.pay', module: 'Payments', description: 'Pay open requests in the dealer portal (single or bulk)', orgTypes: ['DEALER'] },
  { key: 'invoices.view', module: 'Invoices', description: 'See invoices', orgTypes: BOD },
  { key: 'invoices.download', module: 'Invoices', description: 'Download invoice PDFs', orgTypes: BOD },
  { key: 'invoices.retry', module: 'Invoices', description: 'Retry a failed invoice', orgTypes: B },
  { key: 'refunds.view', module: 'Refunds', description: 'See refunds', orgTypes: BOD },
  { key: 'refunds.request', module: 'Refunds', description: 'Request a refund', orgTypes: B },
  { key: 'refunds.approve', module: 'Refunds', description: 'Approve or reject refunds (maker-checker rules still apply)', orgTypes: B },
  { key: 'dealer_dues.view', module: 'Dealer dues', description: 'See the Dealer Dues screen', orgTypes: B },
  { key: 'followups.create', module: 'Dealer dues', description: 'Log dealer follow-ups', orgTypes: B },
  { key: 'reconciliation.view', module: 'Reconciliation', description: 'See reconciliation runs and items', orgTypes: B },
  { key: 'reconciliation.run', module: 'Reconciliation', description: 'Run reconciliation, poll Razorpay, resolve items', orgTypes: B },
  { key: 'reports.view', module: 'Reports', description: 'See reports', orgTypes: BOD },
  { key: 'accounts.view', module: 'Accounts', description: 'Accounts view: Zoho documents by day and the document chain of each payment', orgTypes: B },
  { key: 'accounts.export', module: 'Accounts', description: 'Export the accounts documents (CSV, PDF)', orgTypes: B },
  { key: 'settlements.view', module: 'Settlements', description: 'See Razorpay settlements (expected vs actual, fees, UTR)', orgTypes: B },
  { key: 'settlements.fetch', module: 'Settlements', description: 'Fetch settlements from Razorpay now', orgTypes: B },
  { key: 'reports.export', module: 'Reports', description: 'Export reports and lists (CSV, PDF)', orgTypes: BOD },
  { key: 'warranty.view', module: 'Warranty', description: 'See the Warranty Tracker (own OEM or dealer only for OEM and dealer users)', orgTypes: BOD },
  { key: 'warranty.edit', module: 'Warranty', description: 'Enter or correct a manual commissioning date and serial, sync warranties now', orgTypes: B },
  { key: 'warranty.export', module: 'Warranty', description: 'Export the Warranty Tracker and the warranty register (CSV, PDF)', orgTypes: ['BRIGHTBLU', 'OEM'] },
  { key: 'audit.view', module: 'Audit', description: 'See the audit log', orgTypes: B },
  { key: 'settings.company', module: 'Settings', description: 'Company & GST', orgTypes: B },
  { key: 'settings.skus', module: 'Settings', description: 'Charger SKU master', orgTypes: B },
  { key: 'settings.oems', module: 'Settings', description: 'OEMs: create, profile, unlock, suspend, SKU selection', orgTypes: B },
  { key: 'settings.pricing', module: 'Settings', description: 'OEM pricing', orgTypes: B },
  { key: 'settings.email_templates', module: 'Settings', description: 'Email templates (default and per OEM)', orgTypes: B },
  { key: 'settings.dealers', module: 'Settings', description: 'Dealers of each OEM (upload, add, edit)', orgTypes: B },
  { key: 'settings.users', module: 'Settings', description: 'Users and access', orgTypes: B },
  { key: 'settings.system', module: 'Settings', description: 'System settings (read source, commissioning app)', orgTypes: B },
] as const satisfies readonly { key: string; module: string; description: string; orgTypes: OrgType[] }[];

export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key) as PermissionKey[];
export const SETTINGS_KEYS = PERMISSION_KEYS.filter((k) => k.startsWith('settings.'));

/** The org type each role belongs to (role defaults may only hold permissions allowed for it). */
export const ROLE_ORG: Record<Role, OrgType> = { ADMIN: 'BRIGHTBLU', MANAGER: 'BRIGHTBLU', OPERATIONS: 'BRIGHTBLU', ACCOUNTANT: 'BRIGHTBLU', OEM_USER: 'OEM', OEM_ADMIN: 'OEM', DEALER_USER: 'DEALER' };

const VIEW_OWN: PermissionKey[] = ['dashboard.view', 'bookings.view', 'customer_pii.view', 'payments.view', 'invoices.view', 'invoices.download', 'refunds.view', 'reports.view', 'reports.export'];
/** Role defaults, matching the role table before Step 5i (CLAUDE.md). */
export const ROLE_DEFAULTS: Record<Role, PermissionKey[]> = {
  ADMIN: PERMISSIONS.filter((p) => (p.orgTypes as readonly OrgType[]).includes('BRIGHTBLU')).map((p) => p.key),
  MANAGER: ['dashboard.view', 'bookings.view', 'bookings.create', 'bookings.edit', 'customer_pii.view', 'requests.send', 'requests.cancel', 'payments.view', 'batches.view', 'invoices.view', 'invoices.download', 'invoices.retry', 'refunds.view', 'refunds.request', 'refunds.approve', 'dealer_dues.view', 'followups.create', 'reconciliation.view', 'reconciliation.run', 'reports.view', 'reports.export', 'audit.view', 'settlements.view', 'settlements.fetch', 'accounts.view', 'accounts.export', 'warranty.view', 'warranty.edit', 'warranty.export'],
  OPERATIONS: ['dashboard.view', 'bookings.view', 'bookings.create', 'bookings.edit', 'customer_pii.view', 'requests.send', 'requests.cancel', 'payments.view', 'invoices.view', 'invoices.download', 'invoices.retry', 'refunds.view', 'refunds.request', 'dealer_dues.view', 'followups.create', 'reports.view', 'reports.export', 'warranty.view', 'warranty.edit'],
  ACCOUNTANT: ['dashboard.view', 'payments.view', 'batches.view', 'invoices.view', 'invoices.download', 'reports.view', 'reports.export', 'settlements.view', 'accounts.view', 'accounts.export', 'warranty.view', 'warranty.export'],
  OEM_USER: [...VIEW_OWN, 'warranty.view', 'warranty.export'],
  OEM_ADMIN: [],
  DEALER_USER: [...VIEW_OWN, 'dealer_portal.pay', 'warranty.view'],
};

export const isAllowedFor = (key: string, orgType: OrgType) => !!PERMISSIONS.find((p) => p.key === key && (p.orgTypes as readonly OrgType[]).includes(orgType));

type Db = Prisma.TransactionClient | typeof prisma;
const INIT_KEY = 'role_permissions_initialized';

/**
 * Keeps the catalog in the DB in line with the code (descriptions, modules, org types) and, the first time
 * only, inserts the role defaults. Later edits of role defaults by the Admin are never overwritten.
 * Runs at server start, in the seed and in test resets.
 */
export async function ensurePermissionCatalog(db: Db = prisma) {
  const known = new Set((await db.permission.findMany({ select: { key: true } })).map((p) => p.key));
  for (const [i, p] of PERMISSIONS.entries()) {
    const data = { module: p.module, description: p.description, allowedOrgTypes: [...p.orgTypes], sortOrder: i };
    await db.permission.upsert({ where: { key: p.key }, update: data, create: { key: p.key, ...data } });
  }
  const done = await db.setting.findUnique({ where: { key: INIT_KEY } });
  if (done) {
    // A key added to the catalog later (e.g. settlements.* in Step 6e) gets its role defaults once, when it
    // first appears; Admin edits of the existing keys are never touched.
    const added = PERMISSION_KEYS.filter((k) => !known.has(k));
    const rows = (Object.entries(ROLE_DEFAULTS) as [Role, PermissionKey[]][]).flatMap(([role, keys]) => keys.filter((k) => added.includes(k)).map((permissionKey) => ({ role, permissionKey })));
    if (rows.length) await db.rolePermission.createMany({ data: rows, skipDuplicates: true });
    return;
  }
  await db.rolePermission.createMany({ data: (Object.entries(ROLE_DEFAULTS) as [Role, PermissionKey[]][]).flatMap(([role, keys]) => keys.map((permissionKey) => ({ role, permissionKey }))), skipDuplicates: true });
  await db.setting.create({ data: { key: INIT_KEY, value: true } });
}

/** Effective permissions of one user: role defaults + ALLOW − DENY, only keys allowed for the org type. */
export async function computePermissions(user: { id: string; role: Role; orgType: OrgType }, db: Db = prisma): Promise<Set<string>> {
  const [roleRows, overrides] = await Promise.all([
    db.rolePermission.findMany({ where: { role: user.role }, select: { permissionKey: true } }),
    db.userPermissionOverride.findMany({ where: { userId: user.id }, select: { permissionKey: true, effect: true } }),
  ]);
  const out = new Set(roleRows.map((r) => r.permissionKey));
  for (const o of overrides) if (o.effect === 'ALLOW') out.add(o.permissionKey);
  for (const o of overrides) if (o.effect === 'DENY') out.delete(o.permissionKey);
  for (const k of out) if (!isAllowedFor(k, user.orgType)) out.delete(k);
  return out;
}

/** Cache of effective permissions by user and version; a change bumps users.permissions_version. */
const cache = new Map<string, Set<string>>();
export async function permissionsFor(user: { id: string; role: Role; orgType: OrgType; permissionsVersion: number }) {
  const key = `${user.id}:${user.permissionsVersion}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = await computePermissions(user);
    if (cache.size > 5000) cache.clear();
    cache.set(key, hit);
  }
  return hit;
}

/** Active BrightBlu users who would still hold settings.users (the last-admin guardrail). */
export async function usersAdmins(db: Db = prisma) {
  const users = await db.user.findMany({ where: { active: true, orgType: 'BRIGHTBLU', isService: false }, select: { id: true, role: true, orgType: true } });
  const out: string[] = [];
  for (const u of users) if ((await computePermissions(u, db)).has('settings.users')) out.push(u.id);
  return out;
}
