import { Button, Input, StatusChip } from './ui';
import { api } from '../lib/api';

/*
 * Step 7a: shared pieces for user accounts on every users screen (Users & access, OEM users, dealer users).
 */

export type InviteState = 'INVITED' | 'INVITE_EXPIRED' | 'INVITE_REVOKED' | 'ACTIVE' | 'DISABLED';
export type AccountUser = { id: string; name: string; email: string; active: boolean; status?: 'INVITED' | 'ACTIVE' | 'DISABLED'; inviteState?: InviteState; phone?: string | null; designation?: string | null };

const STATE: Record<InviteState, { text: string; tone: 'success' | 'info' | 'warning' | 'danger' | 'muted' }> = {
  INVITED: { text: 'Invited', tone: 'info' },
  INVITE_EXPIRED: { text: 'Invite expired', tone: 'warning' },
  INVITE_REVOKED: { text: 'Invite revoked', tone: 'warning' },
  ACTIVE: { text: 'Active', tone: 'success' },
  DISABLED: { text: 'Disabled', tone: 'muted' },
};

export const stateOf = (u: AccountUser): InviteState => u.inviteState ?? (u.active ? 'ACTIVE' : 'DISABLED');

export function InviteStateChip({ user }: { user: AccountUser }) {
  const s = STATE[stateOf(user)];
  return <StatusChip tone={s.tone}>{s.text}</StatusChip>;
}

/**
 * Resend invite / Revoke invite (invited users) and Disable / Enable. Runs through /users/:id (settings.users).
 * `run` shows the result message and reloads the list.
 */
export function AccountActions({ user, self, busy, run }: { user: AccountUser; self?: boolean; busy?: boolean; run: (fn: () => Promise<unknown>, ok: string) => unknown }) {
  const state = stateOf(user);
  const call = (path: string) => api(`/users/${user.id}/${path}`, { method: 'POST', body: JSON.stringify({}) });
  return (
    <>
      {(state === 'INVITED' || state === 'INVITE_EXPIRED' || state === 'INVITE_REVOKED') && (
        <Button size="sm" variant="soft" icon="forward_to_inbox" disabled={busy} onClick={() => run(() => call('resend-invite'), `New invite sent to ${user.email}. The old link no longer works.`)}>
          Resend invite
        </Button>
      )}
      {state === 'INVITED' && (
        <Button size="sm" variant="ghost" icon="link_off" disabled={busy} onClick={() => run(() => call('revoke-invite'), `${user.name}'s invite link no longer works.`)}>
          Revoke invite
        </Button>
      )}
      {!self && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => call(state === 'DISABLED' ? 'enable' : 'disable'), state === 'DISABLED' ? `${user.name} is enabled.` : `${user.name} is disabled and signed out.`)}>
          {state === 'DISABLED' ? 'Enable' : 'Disable'}
        </Button>
      )}
    </>
  );
}

export type AccountForm = { name: string; email: string; phone: string; designation: string };
export const emptyAccount: AccountForm = { name: '', email: '', phone: '', designation: '' };

/** Same checks as the API: every field required, a valid email, a 10-digit Indian mobile. */
export function accountErrors(f: AccountForm): Partial<Record<keyof AccountForm, string>> {
  const e: Partial<Record<keyof AccountForm, string>> = {};
  if (!f.name.trim()) e.name = 'Required';
  if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) e.email = 'Enter a valid email';
  const d = f.phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(d)) e.phone = 'Enter a valid 10-digit Indian mobile number';
  if (!f.designation.trim()) e.designation = 'Required';
  return e;
}

export const accountBody = (f: AccountForm) => ({ name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim(), designation: f.designation.trim() });

/** Name, email (read-only when editing), mobile and designation. No password: the user sets it from the invite email. */
export function AccountFields({ f, set, editing, idPrefix, showErrors }: { f: AccountForm; set: (f: AccountForm) => void; editing?: boolean; idPrefix: string; showErrors?: boolean }) {
  const e = showErrors ? accountErrors(f) : {};
  return (
    <>
      <Input id={`${idPrefix}Name`} label="Full name" required value={f.name} onChange={(x) => set({ ...f, name: x.target.value })} error={e.name} />
      <Input id={`${idPrefix}Email`} label="Email" required type="email" value={f.email} readOnly={editing} onChange={(x) => set({ ...f, email: x.target.value })} placeholder="name@company.com" error={e.email} />
      <Input id={`${idPrefix}Phone`} label="Mobile number" required inputMode="tel" value={f.phone} onChange={(x) => set({ ...f, phone: x.target.value })} placeholder="98200 22233" error={e.phone} />
      <Input id={`${idPrefix}Designation`} label="Designation" required value={f.designation} onChange={(x) => set({ ...f, designation: x.target.value })} placeholder="e.g. Accounts Manager" error={e.designation} />
    </>
  );
}

/** The success text after an invite: the email may have failed (then Resend). */
export const invitedText = (name: string, r: { inviteEmail?: 'SENT' | 'FAILED' }) =>
  r.inviteEmail === 'FAILED' ? `${name} added, but the invite email failed. Use Resend invite.` : `${name} invited. They set their password from the email (link valid 72 hours).`;
