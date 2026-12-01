import type { Role } from './api';

export type NavItem = { path: string; label: string; icon: string; roles: Role[]; badge?: string };

const ALL: Role[] = ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT', 'OEM_USER'];
const STAFF_OPS: Role[] = ['ADMIN', 'MANAGER', 'OPERATIONS'];

/**
 * Which roles see which screen (see the role table in CLAUDE.md). Accountant: Dashboard, Invoices, Reports only.
 * OEM_USER (read-only, own OEM): Dashboard, Bookings, Invoices, Refunds, Reports.
 */
export const NAV_ITEMS: NavItem[] = [
  { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', roles: ALL },
  { path: '/bookings', label: 'Bookings', icon: 'electric_bolt', roles: [...STAFF_OPS, 'OEM_USER'] },
  { path: '/dealer-dues', label: 'Dealer Dues', icon: 'account_balance_wallet', roles: STAFF_OPS },
  { path: '/invoices', label: 'Invoices', icon: 'receipt_long', roles: ALL },
  { path: '/refunds', label: 'Refunds', icon: 'currency_exchange', roles: [...STAFF_OPS, 'OEM_USER'] },
  { path: '/reconciliation', label: 'Reconciliation', icon: 'account_balance', roles: ['ADMIN', 'MANAGER'] },
  { path: '/reports', label: 'Reports', icon: 'insights', roles: ALL },
  { path: '/payment-batches', label: 'Payment batches', icon: 'stacks', roles: ['ADMIN', 'MANAGER', 'ACCOUNTANT'] },
  { path: '/audit-log', label: 'Audit Log', icon: 'verified_user', roles: ['ADMIN', 'MANAGER'] },
  { path: '/settings', label: 'Settings', icon: 'settings', roles: ['ADMIN'] },
  // Dealer portal (Step 5i): a dealer user's own screens.
  { path: '/dealer', label: 'Dashboard', icon: 'dashboard', roles: ['DEALER_USER'] },
  { path: '/dealer/bookings', label: 'Bookings', icon: 'electric_bolt', roles: ['DEALER_USER'] },
  { path: '/dealer/pending', label: 'Pending payments', icon: 'pending_actions', roles: ['DEALER_USER'] },
  { path: '/dealer/payments', label: 'Payments', icon: 'payments', roles: ['DEALER_USER'] },
  { path: '/dealer/invoices', label: 'Invoices', icon: 'receipt_long', roles: ['DEALER_USER'] },
  { path: '/dealer/refunds', label: 'Refunds', icon: 'currency_exchange', roles: ['DEALER_USER'] },
  { path: '/dealer/reports', label: 'Statement', icon: 'insights', roles: ['DEALER_USER'] },
];

export const navFor = (role: Role) => NAV_ITEMS.filter((i) => i.roles.includes(role));

/** Roles that can create and edit bookings (and every other booking action). */
export const BOOKING_ROLES: Role[] = STAFF_OPS;
/** Roles that can open the Bookings and Refunds screens (OEM users read only). */
export const BOOKING_VIEW_ROLES: Role[] = [...STAFF_OPS, 'OEM_USER'];
