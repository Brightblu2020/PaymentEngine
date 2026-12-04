import type { OrgType } from './api';

/**
 * Sidebar items (Step 5i): shown when the user holds any of `perms`. `org` limits an item to one org type:
 * dealer users get the dealer portal, everyone else the staff/OEM screens.
 */
export type NavItem = { path: string; label: string; icon: string; perms: string[]; org: 'STAFF' | 'DEALER'; badge?: string };

export const SETTINGS_PERMS = ['settings.company', 'settings.skus', 'settings.oems', 'settings.pricing', 'settings.email_templates', 'settings.dealers', 'settings.users', 'settings.system'];

export const NAV_ITEMS: NavItem[] = [
  { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', perms: ['dashboard.view'], org: 'STAFF' },
  { path: '/bookings', label: 'Bookings', icon: 'electric_bolt', perms: ['bookings.view'], org: 'STAFF' },
  { path: '/warranty', label: 'Warranty Tracker', icon: 'verified', perms: ['warranty.view'], org: 'STAFF' },
  { path: '/dealer-dues', label: 'Dealer Dues', icon: 'account_balance_wallet', perms: ['dealer_dues.view'], org: 'STAFF' },
  { path: '/invoices', label: 'Invoices', icon: 'receipt_long', perms: ['invoices.view'], org: 'STAFF' },
  { path: '/accounts', label: 'Accounts', icon: 'menu_book', perms: ['accounts.view'], org: 'STAFF' },
  { path: '/refunds', label: 'Refunds', icon: 'currency_exchange', perms: ['refunds.view'], org: 'STAFF' },
  { path: '/reconciliation', label: 'Reconciliation', icon: 'account_balance', perms: ['reconciliation.view'], org: 'STAFF' },
  { path: '/reports', label: 'Reports', icon: 'insights', perms: ['reports.view'], org: 'STAFF' },
  { path: '/payment-batches', label: 'Payment batches', icon: 'stacks', perms: ['batches.view'], org: 'STAFF' },
  { path: '/settlements', label: 'Settlements', icon: 'account_balance', perms: ['settlements.view'], org: 'STAFF' },
  { path: '/audit-log', label: 'Audit Log', icon: 'verified_user', perms: ['audit.view'], org: 'STAFF' },
  { path: '/settings', label: 'Settings', icon: 'settings', perms: SETTINGS_PERMS, org: 'STAFF' },
  // Dealer portal (Step 5i): a dealer user's own screens.
  { path: '/dealer', label: 'Dashboard', icon: 'dashboard', perms: ['dashboard.view'], org: 'DEALER' },
  { path: '/dealer/bookings', label: 'Bookings', icon: 'electric_bolt', perms: ['bookings.view'], org: 'DEALER' },
  { path: '/dealer/pending', label: 'Pending payments', icon: 'pending_actions', perms: ['dealer_portal.pay', 'payments.view'], org: 'DEALER' },
  { path: '/dealer/payments', label: 'Payments', icon: 'payments', perms: ['payments.view'], org: 'DEALER' },
  { path: '/dealer/invoices', label: 'Invoices', icon: 'receipt_long', perms: ['invoices.view'], org: 'DEALER' },
  { path: '/dealer/refunds', label: 'Refunds', icon: 'currency_exchange', perms: ['refunds.view'], org: 'DEALER' },
  { path: '/dealer/warranty', label: 'Warranty', icon: 'verified', perms: ['warranty.view'], org: 'DEALER' },
  { path: '/dealer/reports', label: 'Statement', icon: 'insights', perms: ['reports.view'], org: 'DEALER' },
];

/** The sidebar for an org type and a set of permissions (also used for the Admin's "what this user sees" preview). */
export const navFor = (orgType: OrgType, permissions: Set<string> | string[]) => {
  const has = (k: string) => (permissions instanceof Set ? permissions.has(k) : permissions.includes(k));
  const org = orgType === 'DEALER' ? 'DEALER' : 'STAFF';
  return NAV_ITEMS.filter((i) => i.org === org && i.perms.some(has));
};
