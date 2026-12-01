import { useCallback, useEffect, useState } from 'react';
import { Dialog } from '../components/payments';
import { Button, Card, CardHeader, RoleBadge, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api } from '../lib/api';
import { useOem } from '../lib/oem';

type UserRow = { id: string; name: string; email: string; role: string; active: boolean; oems: { id: string; name: string }[] };

/** Settings → Users access (Admin): limit a user to some OEMs. No OEM ticked = all OEMs. Roles do not change here. */
export function UserAccess() {
  const { oems } = useOem();
  const [items, setItems] = useState<UserRow[] | null>(null);
  const [edit, setEdit] = useState<UserRow | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ items: UserRow[] }>('/users')
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    if (!edit) return;
    setBusy(true);
    try {
      await api(`/users/${edit.id}/oem-access`, { method: 'PUT', body: JSON.stringify({ oemIds: picked }) });
      setMsg({ ok: true, text: `${edit.name}: ${picked.length ? `${picked.length} OEM(s) only` : 'all OEMs'}. Saved in the audit log.` });
      setEdit(null);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Users access" subtitle="LIMIT A USER TO SOME OEMS • NOTHING TICKED = ALL OEMS • THE API ENFORCES IT ON EVERY QUERY" accent="cyan" />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <Table
        head={
          <>
            <Th>User</Th>
            <Th>Role</Th>
            <Th>OEM access</Th>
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
            <Td align="right">
              <Button
                size="sm"
                variant="soft"
                icon="tune"
                onClick={() => {
                  setEdit(u);
                  setPicked(u.oems.map((o) => o.id));
                }}
              >
                Change
              </Button>
            </Td>
          </Tr>
        ))}
      </Table>
      {edit && (
        <Dialog
          title={`OEM access for ${edit.name}`}
          onClose={() => setEdit(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy} onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface-variant mb-space-sm">Tick the OEMs this user may see. Leave all unticked for access to every OEM, including new ones.</p>
          <div className="flex flex-col gap-1">
            {oems.map((o) => (
              <label key={o.id} className="flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
                <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />
                {o.name} <span className="text-outline">({o.status.toLowerCase()})</span>
              </label>
            ))}
          </div>
        </Dialog>
      )}
    </Card>
  );
}
