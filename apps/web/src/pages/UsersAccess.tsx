import { useCallback, useEffect, useMemo, useState } from 'react';
import { Dialog, SlideOver } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, RoleBadge, Select, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api, ApiError, type OrgType } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';
import { navFor } from '../lib/nav';
import { useOem } from '../lib/oem';
import { UserDialog, type UserRow } from './UserAccess';

/*
 * Settings → Users & access (needs settings.users, Step 5i). Users of every org type with filters; per user
 * an Access matrix (role default, override, effective, with a reason for every change) and a preview of what
 * the user will see; and the default permissions of every role.
 */

type Role = 'ADMIN' | 'MANAGER' | 'OPERATIONS' | 'ACCOUNTANT' | 'OEM_USER' | 'OEM_ADMIN' | 'DEALER_USER';
type ListUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  orgType: OrgType;
  active: boolean;
  lastLoginAt: string | null;
  oems: { id: string; name: string }[];
  oem: { id: string; name: string } | null;
  dealer: { id: string; name: string; dealerCode: string } | null;
  overrides: number;
};
type Source = 'FROM_ROLE' | 'ALLOWED_BY_OVERRIDE' | 'DENIED_BY_OVERRIDE' | 'NONE';
type AccessRow = { key: string; module: string; description: string; allowedForOrg: boolean; roleDefault: boolean; override: { effect: 'ALLOW' | 'DENY'; reason: string; setBy: string; setAt: string } | null; effective: boolean; source: Source };
type Access = { user: ListUser; permissions: AccessRow[]; effective: string[] };
type Catalog = { key: string; module: string; description: string; orgTypes: OrgType[] };
type RoleRow = { role: Role; orgType: OrgType; users: number; keys: string[] };

const ROLES: Role[] = ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT', 'OEM_USER', 'OEM_ADMIN', 'DEALER_USER'];
const SOURCE: Record<Source, { text: string; tone: 'info' | 'success' | 'danger' | 'muted' }> = {
  FROM_ROLE: { text: 'From role', tone: 'info' },
  ALLOWED_BY_OVERRIDE: { text: 'Allowed by override', tone: 'success' },
  DENIED_BY_OVERRIDE: { text: 'Denied by override', tone: 'danger' },
  NONE: { text: 'Off', tone: 'muted' },
};
const errText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);
const orgLabel = (u: ListUser) => (u.orgType === 'DEALER' ? `${u.dealer?.name ?? 'Dealer'} (${u.oem?.name ?? ''})` : u.orgType === 'OEM' ? (u.oem?.name ?? 'OEM') : 'BrightBlu');
const byModule = <T extends { module: string }>(rows: T[]) => rows.reduce<Record<string, T[]>>((acc, r) => ((acc[r.module] ??= []).push(r), acc), {});

export function UsersAccess() {
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  return (
    <div className="flex flex-col gap-space-lg">
      <div role="tablist" className="flex gap-1 bg-surface-container-low rounded-xl p-1 w-fit">
        {(
          [
            ['users', 'Users', 'group'],
            ['roles', 'Roles', 'badge'],
          ] as const
        ).map(([k, label, icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('flex items-center gap-1.5 px-space-md py-2 rounded-lg font-label-ui text-label-ui', tab === k ? 'bg-surface-container-high text-on-surface' : 'text-on-surface-variant hover:text-on-surface')}>
            <Icon name={icon} className="text-base" />
            {label}
          </button>
        ))}
      </div>
      {tab === 'users' ? <UsersTab /> : <RolesTab />}
    </div>
  );
}

/* ---------------------------------------------------------------- users */

function UsersTab() {
  const { user: me } = useAuth();
  const { oems } = useOem();
  const [f, setF] = useState({ orgType: 'ALL', oemId: '', dealerId: '', role: '', q: '' });
  const [dealers, setDealers] = useState<{ id: string; name: string; dealerCode: string }[]>([]);
  const [items, setItems] = useState<ListUser[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [access, setAccess] = useState<ListUser | null>(null);
  const [edit, setEdit] = useState<UserRow | 'new' | null>(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    api<{ items: ListUser[] }>(`/users?${qs}`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [f]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    if (!f.oemId) return setDealers([]);
    api<{ items: { id: string; name: string; dealerCode: string }[] }>(`/dealer-master?oemId=${f.oemId}`)
      .then((r) => setDealers(r.items))
      .catch(() => setDealers([]));
  }, [f.oemId]);

  return (
    <Card>
      <CardHeader
        title="Users"
        accent="cyan"
        subtitle="BRIGHTBLU, OEM AND DEALER USERS • OPEN A USER FOR THEIR ACCESS • EVERY CHANGE NEEDS A REASON AND IS AUDITED"
        aside={
          <Button variant="primary" icon="person_add" onClick={() => setEdit('new')}>
            Invite BrightBlu user
          </Button>
        }
      />
      <div className="px-space-md pt-space-sm grid grid-cols-2 md:grid-cols-5 gap-space-sm">
        <Select aria-label="Org type" value={f.orgType} onChange={(e) => setF({ ...f, orgType: e.target.value })}>
          <option value="ALL">All org types</option>
          <option value="BRIGHTBLU">BrightBlu</option>
          <option value="OEM">OEM</option>
          <option value="DEALER">Dealer</option>
        </Select>
        <Select aria-label="OEM" value={f.oemId} onChange={(e) => setF({ ...f, oemId: e.target.value, dealerId: '' })}>
          <option value="">All OEMs</option>
          {oems.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </Select>
        <Select aria-label="Dealer" value={f.dealerId} disabled={!f.oemId} onChange={(e) => setF({ ...f, dealerId: e.target.value })}>
          <option value="">{f.oemId ? 'All dealers' : 'Pick an OEM for dealers'}</option>
          {dealers.map((d) => (
            <option key={d.id} value={d.id}>{d.name} ({d.dealerCode})</option>
          ))}
        </Select>
        <Select aria-label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
          <option value="">All roles</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </Select>
        <input aria-label="Search users" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name or email" className="bg-surface-container text-on-surface font-body-sm text-body-sm px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
      </div>
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <Table head={<><Th>User</Th><Th>Organisation</Th><Th>Role</Th><Th align="right">Overrides</Th><Th>Status</Th><Th>Last sign-in</Th><Th align="right">Action</Th></>} empty={items?.length === 0 && <EmptyState icon="group" title="No users match" />}>
        {(items ?? []).map((u) => (
          <Tr key={u.id}>
            <Td>
              <div className="flex flex-col">
                <span className="font-label-ui text-label-ui text-on-surface">{u.name}</span>
                <span className="font-data-mono text-data-mono text-on-surface-variant">{u.email}</span>
              </div>
            </Td>
            <Td>
              {orgLabel(u)}
              {u.orgType === 'BRIGHTBLU' && <div className="font-body-sm text-body-sm text-on-surface-variant">{u.oems.length ? u.oems.map((o) => o.name).join(', ') : 'All OEMs'}</div>}
            </Td>
            <Td><RoleBadge role={u.role} /></Td>
            <Td align="right" className="font-data-mono text-data-mono">{u.overrides || '—'}</Td>
            <Td><StatusChip tone={u.active ? 'success' : 'muted'}>{u.active ? 'Active' : 'Inactive'}</StatusChip></Td>
            <Td className="font-data-mono text-data-mono text-on-surface-variant">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</Td>
            <Td align="right">
              <div className="flex justify-end gap-1">
                {u.orgType === 'BRIGHTBLU' && (
                  <Button size="sm" variant="ghost" icon="tune" onClick={() => setEdit({ id: u.id, name: u.name, email: u.email, role: u.role as UserRow['role'], active: u.active, lastLoginAt: u.lastLoginAt, oems: u.oems })}>
                    Edit
                  </Button>
                )}
                <Button size="sm" variant="soft" icon="admin_panel_settings" onClick={() => setAccess(u)}>
                  Access
                </Button>
              </div>
            </Td>
          </Tr>
        ))}
      </Table>
      {access && <AccessPanel user={access} onClose={() => { setAccess(null); load(); }} />}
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

/** One user's Access tab: the matrix, reset, and a preview of their sidebar and main actions. */
function AccessPanel({ user, onClose }: { user: ListUser; onClose: () => void }) {
  const { user: me, refresh } = useAuth();
  const [a, setA] = useState<Access | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState<{ row: AccessRow; want: boolean } | 'reset' | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Access>(`/users/${user.id}/access`)
      .then(setA)
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [user.id]);
  useEffect(load, [load]);

  const apply = async () => {
    if (!ask || reason.trim().length < 5) return;
    setBusy(true);
    try {
      if (ask === 'reset') {
        await api(`/users/${user.id}/permissions/reset`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
        setMsg({ ok: true, text: 'Back to the role defaults.' });
      } else {
        // Wanted state equal to the role default → remove the override; otherwise ALLOW or DENY.
        const effect = ask.want === ask.row.roleDefault ? null : ask.want ? 'ALLOW' : 'DENY';
        await api(`/users/${user.id}/permissions/${ask.row.key}`, { method: 'PUT', body: JSON.stringify({ effect, reason: reason.trim() }) });
        setMsg({ ok: true, text: `${ask.row.description}: ${ask.want ? 'on' : 'off'}. Applies on their next request.` });
      }
      setAsk(null);
      setReason('');
      load();
      if (user.id === me?.id) await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Could not save') });
    } finally {
      setBusy(false);
    }
  };

  const preview = useMemo(() => {
    if (!a) return null;
    const eff = new Set(a.effective);
    return { nav: navFor(a.user.orgType, eff), actions: a.permissions.filter((p) => p.effective && !p.key.endsWith('.view')) };
  }, [a]);

  return (
    <SlideOver title={`Access: ${user.name}`} badge={user.role} subtitle={`${user.email} • ${orgLabel(user)}`} onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      {msg && <p role="status" className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      {!a ? (
        <p className="font-data-mono text-data-mono text-on-surface-variant">Loading…</p>
      ) : (
        <div className="flex flex-col gap-space-md">
          <div className="rounded-lg bg-surface-container px-space-md py-2 font-body-sm text-body-sm text-on-surface">
            {a.user.orgType === 'BRIGHTBLU' && <>OEM access: <strong>{a.user.oems.length ? a.user.oems.map((o) => o.name).join(', ') : 'All OEMs'}</strong> (Edit to change). </>}
            {a.user.orgType === 'OEM' && <>OEM user of <strong>{a.user.oem?.name}</strong>: sees only this OEM, read-only. </>}
            {a.user.orgType === 'DEALER' && <>Dealer user of <strong>{a.user.dealer?.name}</strong> ({a.user.oem?.name}): sees only this dealer. </>}
            Permissions never widen which OEMs or dealers they see.
          </div>
          {preview && (
            <div className="rounded-lg bg-surface-container-lowest px-space-md py-2">
              <span className="font-label-caps text-label-caps text-on-surface-variant">WHAT THIS USER WILL SEE</span>
              <div className="flex flex-wrap gap-1 mt-1">
                {preview.nav.length ? preview.nav.map((n) => <StatusChip key={n.path} tone="info">{n.label}</StatusChip>) : <span className="font-body-sm text-body-sm text-outline">No screens</span>}
              </div>
              <div className="font-body-sm text-body-sm text-on-surface-variant mt-1">
                Can: {preview.actions.length ? preview.actions.map((p) => p.description.toLowerCase()).join('; ') : 'view only'}
              </div>
            </div>
          )}
          {Object.entries(byModule(a.permissions)).map(([module, rows]) => (
            <div key={module}>
              <span className="font-label-caps text-label-caps text-on-surface-variant">{module.toUpperCase()}</span>
              <ul className="flex flex-col gap-1 mt-1">
                {rows.map((r) => (
                  <li key={r.key} className={cx('flex items-center justify-between gap-space-sm rounded-lg px-space-md py-2', r.allowedForOrg ? 'bg-surface-container' : 'bg-surface-container-low opacity-60')}>
                    <span className="min-w-0">
                      <span className="font-body-sm text-body-sm text-on-surface block">{r.description}</span>
                      <span className="font-data-mono text-data-mono text-outline">{r.key}</span>
                      {r.override && <span className="font-body-sm text-body-sm text-on-surface-variant block">“{r.override.reason}” • {r.override.setBy} • {formatDateTime(r.override.setAt)}</span>}
                      {!r.allowedForOrg && <span className="font-body-sm text-body-sm text-outline block">Not available for {a.user.orgType.toLowerCase()} users</span>}
                    </span>
                    <span className="flex items-center gap-space-sm shrink-0">
                      <StatusChip tone={SOURCE[r.source].tone}>{SOURCE[r.source].text}</StatusChip>
                      <input type="checkbox" role="switch" aria-label={r.description} checked={r.effective} disabled={!r.allowedForOrg || busy} onChange={(e) => { setReason(''); setAsk({ row: r, want: e.target.checked }); }} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="flex justify-end">
            <Button variant="ghost" icon="restart_alt" disabled={!a.permissions.some((p) => p.override)} onClick={() => { setReason(''); setAsk('reset'); }}>
              Reset to role defaults
            </Button>
          </div>
        </div>
      )}
      {ask && (
        <Dialog
          title={ask === 'reset' ? 'Reset to role defaults?' : `${ask.want ? 'Turn on' : 'Turn off'}: ${ask.row.description}`}
          onClose={() => setAsk(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setAsk(null)}>Cancel</Button>
              <Button variant="primary" disabled={busy || reason.trim().length < 5} onClick={apply}>Save</Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface-variant mb-space-sm">
            {ask === 'reset' ? `All overrides of ${user.name} are removed; they get exactly the ${user.role} defaults.` : ask.want === ask.row.roleDefault ? `This matches the ${user.role} default, so the override is removed.` : `This becomes an override (${ask.want ? 'ALLOW' : 'DENY'}) on top of the ${user.role} defaults.`}
          </p>
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">REASON (REQUIRED, IN THE AUDIT LOG)</span>
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
        </Dialog>
      )}
    </SlideOver>
  );
}

/* ---------------------------------------------------------------- roles */

function RolesTab() {
  const { refresh } = useAuth();
  const [data, setData] = useState<{ catalog: Catalog[]; roles: RoleRow[] } | null>(null);
  const [role, setRole] = useState<Role>('OPERATIONS');
  const [keys, setKeys] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ affectedUsers: number; added: string[]; removed: string[] } | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ catalog: Catalog[]; roles: RoleRow[] }>('/users/roles/permissions')
      .then(setData)
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(load, [load]);
  const current = data?.roles.find((r) => r.role === role);
  useEffect(() => setKeys(current?.keys ?? []), [current]);
  const dirty = !!current && [...keys].sort().join() !== [...current.keys].sort().join();

  const send = async (confirmIt: boolean) => {
    setBusy(true);
    try {
      const r = await api<{ affectedUsers: number; added: string[]; removed: string[] }>(`/users/roles/${role}/permissions`, { method: 'PUT', body: JSON.stringify({ keys, reason: confirmIt ? reason.trim() : 'Preview of the change', confirm: confirmIt }) });
      if (!confirmIt) {
        setReason('');
        setConfirm(r);
        return;
      }
      setConfirm(null);
      setMsg({ ok: true, text: `${role} defaults saved: ${r.affectedUsers} user(s) get them on their next request.` });
      load();
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Could not save') });
    } finally {
      setBusy(false);
    }
  };

  if (!data || !current) return <p className="font-data-mono text-data-mono text-on-surface-variant">{msg?.text ?? 'Loading…'}</p>;
  return (
    <Card>
      <CardHeader
        title="Role defaults"
        accent="cyan"
        subtitle="WHAT EVERY USER OF A ROLE GETS • USER OVERRIDES STAY ON TOP"
        aside={
          <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {data.roles.map((r) => (
              <option key={r.role} value={r.role}>{r.role} ({r.users} users)</option>
            ))}
          </Select>
        }
      />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <div className="p-space-md grid grid-cols-1 lg:grid-cols-2 gap-space-md">
        {Object.entries(byModule(data.catalog)).map(([module, rows]) => (
          <div key={module} className="rounded-lg bg-surface-container px-space-md py-2">
            <span className="font-label-caps text-label-caps text-on-surface-variant">{module.toUpperCase()}</span>
            {rows.map((p) => {
              const allowed = p.orgTypes.includes(current.orgType);
              return (
                <label key={p.key} className={cx('flex items-start gap-2 py-1 font-body-sm text-body-sm', allowed ? 'text-on-surface' : 'text-outline')}>
                  <input type="checkbox" disabled={!allowed || busy} checked={keys.includes(p.key)} onChange={(e) => setKeys((k) => (e.target.checked ? [...k, p.key] : k.filter((x) => x !== p.key)))} />
                  <span>
                    {p.description} <span className="font-data-mono text-data-mono text-outline">{p.key}</span>
                    {!allowed && <span className="block">Not available for {current.orgType.toLowerCase()} users</span>}
                  </span>
                </label>
              );
            })}
          </div>
        ))}
      </div>
      <div className="px-space-md pb-space-md flex justify-end gap-space-sm">
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => setKeys(current.keys)}>Undo</Button>
        <Button variant="primary" icon="save" disabled={!dirty || busy} onClick={() => send(false)}>Save {role} defaults</Button>
      </div>
      {confirm && (
        <Dialog
          title={`Change ${role} defaults?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="primary" disabled={busy || reason.trim().length < 5} onClick={() => send(true)}>Apply to {confirm.affectedUsers} user(s)</Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">
            <strong>{confirm.affectedUsers}</strong> user(s) with this role are affected on their next request.
          </p>
          <ul className="font-body-sm text-body-sm my-space-sm">
            {confirm.added.map((k) => <li key={k} className="text-bb-status-available">+ {k}</li>)}
            {confirm.removed.map((k) => <li key={k} className="text-error">− {k}</li>)}
          </ul>
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">REASON (REQUIRED, IN THE AUDIT LOG)</span>
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
        </Dialog>
      )}
    </Card>
  );
}
