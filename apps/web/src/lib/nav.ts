import type { Role } from './api';

export type NavItem = { path: string; label: string; icon: string; roles: Role[]; badge?: string };

const ALL: Role[] = ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'];

/** Which roles see which screen (see the role table in CLAUDE.md). Accountant: Dashboard, Invoices, Reports only. */
export const NAV_ITEMS: NavItem[] = [
  { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', roles: ALL },
  { path: '/bookings', label: 'Bookings', icon: 'electric_bolt', roles: ['ADMIN', 'MANAGER', 'OPERATIONS'], badge: 'HONDA EV' },
  { path: '/dealer-dues', label: 'Dealer Dues', icon: 'account_balance_wallet', roles: ['ADMIN', 'MANAGER', 'OPERATIONS'] },
  { path: '/invoices', label: 'Invoices', icon: 'receipt_long', roles: ALL },
  { path: '/refunds', label: 'Refunds', icon: 'currency_exchange', roles: ['ADMIN', 'MANAGER', 'OPERATIONS'] },
  { path: '/reconciliation', label: 'Reconciliation', icon: 'account_balance', roles: ['ADMIN', 'MANAGER'] },
  { path: '/reports', label: 'Reports', icon: 'insights', roles: ALL },
  { path: '/audit-log', label: 'Audit Log', icon: 'verified_user', roles: ['ADMIN', 'MANAGER'] },
  { path: '/settings', label: 'Settings', icon: 'settings', roles: ['ADMIN'] },
];

export const navFor = (role: Role) => NAV_ITEMS.filter((i) => i.roles.includes(role));

/** Roles that can create and edit bookings. */
export const BOOKING_ROLES: Role[] = ['ADMIN', 'MANAGER', 'OPERATIONS'];
