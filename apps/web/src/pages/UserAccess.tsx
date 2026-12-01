import { useCallback, useEffect, useState } from 'react';
import { Dialog } from '../components/payments';
import { Button, Card, CardHeader, Input, RoleBadge, Select, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import { useOem } from '../lib/oem';

export type StaffRole = 'ADMIN' | 'MANAGER' | 'OPERATIONS' | 'ACCOUNTANT';
export type UserRow = { id: string; name: string; email: string; role: StaffRole; active: boolean; lastLoginAt: string | null; oems: { id: string; name: string }[] };
const ROLES: StaffRole[] = ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'];

/**
 * Global settings → BrightBlu users (Admin): invite (test mode: they sign in with the test password), role,
 * OEM restriction (none ticked = all OEMs) and activate/deactivate. OEM users are under OEMs → [OEM] → Users.
 */
export function UserAccess() {
  const { user: me } = useAuth();
  const [items, setItems] = useState<UserRow[] | null>(null);
  const [edit, setEdit] = useState<UserRow | 'new' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    api<{ items: UserRow[] }>('/users')
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(load, [load]);

  const toggle = async (u: UserRow) => {
    try {
      await api(`/users/${u.id}`, { method: 'PATCH', body: JSON.stringify({ active: !u.active }) });
      setMsg({ ok: true, text: `${u.name} is now ${u.active ? 'inactive' : 'active'}.` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed' });
    }
  };

  return (
    <Card>
      <CardHeader
        title="BrightBlu users"
        subtitle="ROLE AND OEM ACCESS • NOTHING TICKED = ALL OEMS • EVERY CHANGE IS AUDITED"
        accent="cyan"
        aside={
          <Button variant="primary" icon="person_add" onClick={() => setEdit('new')}>
            Invite user
          </Button>
        }
      />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <Table
        head={
          <>
            <Th>User</Th>
            <Th>Role</Th>
            <Th>OEM access</Th>
            <Th>Last sign-in</Th>
            <Th>Status</Th>
            <Th align="right">Action</Th>
          </>
        }
      >
        {(items ?? []).map((u) => (
          <Tr key={u.id}>
            <Td>
              <div className="flex flex-col">
                <span className="font-label-ui text-label-ui text-on-surface">{u.name}</span>
                <span className="font-data-mono text-data-mono text-on-surface-variant">{u.email}</span>
              </div>
            </Td>
            <Td>
              <RoleBadge role={u.role} />
            </Td>
            <Td>
              <div className="flex flex-wrap gap-1">
                {u.oems.length === 0 ? <StatusChip tone="info">All OEMs</StatusChip> : u.oems.map((o) => <StatusChip key={o.id} tone="primary">{o.name}</StatusChip>)}
              </div>
            </Td>
            <Td className="font-data-mono text-data-mono text-on-surface-variant">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</Td>
            <Td>
              <StatusChip tone={u.active ? 'success' : 'muted'}>{u.active ? 'Active' : 'Inactive'}</StatusChip>
            </Td>
            <Td align="right">
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" icon="tune" onClick={() => setEdit(u)}>
                  Edit
                </Button>
                {u.id !== me?.id && (
                  <Button size="sm" variant="soft" onClick={() => toggle(u)}>
                    {u.active ? 'Deactivate' : 'Activate'}
                  </Button>
                )}
              </div>
            </Td>
          </Tr>
        ))}
      </Table>
      {edit && (
        <UserDialog
          user={edit === 'new' ? null : edit}
          self={edit !== 'new' && edit.id === me?.id}
          onClose={() => setEdit(null)}
          onSaved={(text) => {
            setEdit(null);
            setMsg({ ok: true, text });
            load();
          }}
        />
      )}
    </Card>
  );
}

export function UserDialog({ user, self, onClose, onSaved }: { user: UserRow | null; self: boolean; onClose: () => void; onSaved: (text: string) => void }) {
  const { oems } = useOem();
  const [f, setF] = useState({ email: user?.email ?? '', name: user?.name ?? '', role: user?.role ?? ('OPERATIONS' as StaffRole) });
  const [picked, setPicked] = useState<string[]>(user?.oems.map((o) => o.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!user) {
        await api('/users', { method: 'POST', body: JSON.stringify({ email: f.email.trim(), name: f.name.trim(), role: f.role, oemIds: picked }) });
        onSaved(`${f.name.trim()} invited. In test mode they sign in with the test password.`);
      } else {
        if (f.name.trim() !== user.name || f.role !== user.role) await api(`/users/${user.id}`, { method: 'PATCH', body: JSON.stringify({ name: f.name.trim(), role: f.role }) });
        const before = user.oems.map((o) => o.id).sort().join();
        if ([...picked].sort().join() !== before) await api(`/users/${user.id}/oem-access`, { method: 'PUT', body: JSON.stringify({ oemIds: picked }) });
        onSaved(`${f.name.trim()} saved. The change is in the audit log.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={user ? `Edit ${user.name}` : 'Invite a BrightBlu user'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !f.name.trim() || !f.email.trim()} onClick={save}>
            {user ? 'Save' : 'Invite'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-space-md">
        {error && <p role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm">{error}</p>}
        <Input id="uEmail" label="Email" required value={f.email} readOnly={!!user} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="name@brightblu.com" />
        <Input id="uName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Select id="uRole" label="Role" value={f.role} disabled={self} onChange={(e) => setF({ ...f, role: e.target.value as StaffRole })}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
        {self && <p className="-mt-space-sm font-body-sm text-body-sm text-outline">You cannot change your own role.</p>}
        <div>
          <span className="font-label-caps text-label-caps text-on-surface-variant">OEM ACCESS (NONE TICKED = ALL OEMS, INCLUDING NEW ONES)</span>
          <div className="flex flex-col gap-1 mt-1">
            {oems.map((o) => (
              <label key={o.id} className="flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
                <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />
                {o.name} <span className="text-outline">({o.status.toLowerCase()})</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
