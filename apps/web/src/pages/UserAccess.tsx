import { useEffect, useState } from 'react';
import { AccountFields, accountBody, accountErrors, invitedText, type AccountForm } from '../components/accounts';
import { Dialog } from '../components/payments';
import { Select } from '../components/ui';
import { Button } from '../components/ui';
import { api, type OrgType } from '../lib/api';
import { useOem } from '../lib/oem';

export type StaffRole = 'ADMIN' | 'MANAGER' | 'OPERATIONS' | 'ACCOUNTANT';
/** A user being edited (Users & access). */
export type UserRow = {
  id: string;
  name: string;
  email: string;
  role: string;
  orgType: OrgType;
  phone: string | null;
  designation: string | null;
  oems: { id: string; name: string }[];
};
const STAFF_ROLES: StaffRole[] = ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'];

/**
 * Settings → Users & access: add a user of any org type (BRIGHTBLU, OEM or dealer) or edit one. A new user gets an
 * invite email with a set-password link (Step 7a); there is no password field. BRIGHTBLU users: role and OEM
 * restriction (none ticked = all OEMs). OEM users: their OEM. Dealer users: OEM and dealer.
 */
export function UserDialog({ user, self, onClose, onSaved }: { user: UserRow | null; self: boolean; onClose: () => void; onSaved: (text: string) => void }) {
  const { oems } = useOem();
  const [acc, setAcc] = useState<AccountForm>({ name: user?.name ?? '', email: user?.email ?? '', phone: user?.phone ?? '', designation: user?.designation ?? '' });
  const [orgType, setOrgType] = useState<OrgType>(user?.orgType ?? 'BRIGHTBLU');
  const [role, setRole] = useState<string>(user?.role ?? 'OPERATIONS');
  const [oemId, setOemId] = useState('');
  const [dealerId, setDealerId] = useState('');
  const [dealers, setDealers] = useState<{ id: string; name: string; dealerCode: string }[]>([]);
  const [picked, setPicked] = useState<string[]>(user?.oems.map((o) => o.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (orgType !== 'DEALER' || !oemId) return setDealers([]);
    api<{ items: { id: string; name: string; dealerCode: string }[] }>(`/dealer-master?oemId=${oemId}`)
      .then((r) => setDealers(r.items))
      .catch(() => setDealers([]));
  }, [orgType, oemId]);

  const pickOrg = (o: OrgType) => {
    setOrgType(o);
    setRole(o === 'OEM' ? 'OEM_USER' : o === 'DEALER' ? 'DEALER_USER' : 'OPERATIONS');
    setDealerId('');
  };
  const missingOrg = !user && ((orgType !== 'BRIGHTBLU' && !oemId) || (orgType === 'DEALER' && !dealerId));

  const save = async () => {
    setTried(true);
    if (Object.keys(accountErrors(acc)).length || missingOrg) return;
    setBusy(true);
    setError(null);
    try {
      if (!user) {
        const r = await api<{ inviteEmail?: 'SENT' | 'FAILED' }>('/users', {
          method: 'POST',
          body: JSON.stringify({ ...accountBody(acc), orgType, role, ...(orgType !== 'BRIGHTBLU' ? { oemId } : {}), ...(orgType === 'DEALER' ? { dealerId } : {}), oemIds: orgType === 'BRIGHTBLU' ? picked : [] }),
        });
        onSaved(invitedText(acc.name.trim(), r));
      } else {
        const { email: _email, ...fields } = accountBody(acc);
        const patch: Record<string, string> = {};
        for (const [k, v] of Object.entries(fields)) if (v !== ((user as Record<string, unknown>)[k] ?? '')) patch[k] = v;
        if (user.orgType === 'BRIGHTBLU' && role !== user.role) patch.role = role;
        if (Object.keys(patch).length) await api(`/users/${user.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
        if (user.orgType === 'BRIGHTBLU' && [...picked].sort().join() !== user.oems.map((o) => o.id).sort().join()) {
          await api(`/users/${user.id}/oem-access`, { method: 'PUT', body: JSON.stringify({ oemIds: picked }) });
        }
        onSaved(`${acc.name.trim()} saved. The change is in the audit log.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={user ? `Edit ${user.name}` : 'Add a user'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {user ? 'Save' : 'Send invite'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-space-md">
        {error && <p role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm">{error}</p>}
        {!user && (
          <Select id="uOrg" label="User type" value={orgType} onChange={(e) => pickOrg(e.target.value as OrgType)}>
            <option value="BRIGHTBLU">BRIGHTBLU team</option>
            <option value="OEM">OEM user (read-only, one OEM)</option>
            <option value="DEALER">Dealer user (dealer portal)</option>
          </Select>
        )}
        <AccountFields f={acc} set={setAcc} editing={!!user} idPrefix="u" showErrors={tried} />
        {orgType === 'BRIGHTBLU' && (
          <Select id="uRole" label="Role" value={role} disabled={self} onChange={(e) => setRole(e.target.value)}>
            {STAFF_ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        )}
        {self && <p className="-mt-space-sm font-body-sm text-body-sm text-outline">You cannot change your own role.</p>}
        {!user && orgType !== 'BRIGHTBLU' && (
          <Select id="uOem" label="OEM" required value={oemId} onChange={(e) => { setOemId(e.target.value); setDealerId(''); }} error={tried && !oemId ? 'Select the OEM' : undefined}>
            <option value="">Select the OEM</option>
            {oems.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        )}
        {!user && orgType === 'DEALER' && (
          <Select id="uDealer" label="Dealer" required value={dealerId} disabled={!oemId} onChange={(e) => setDealerId(e.target.value)} error={tried && oemId && !dealerId ? 'Select the dealer' : undefined}>
            <option value="">{oemId ? 'Select the dealer' : 'Select the OEM first'}</option>
            {dealers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.dealerCode})
              </option>
            ))}
          </Select>
        )}
        {orgType === 'BRIGHTBLU' && (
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
        )}
        {!user && <p className="font-body-sm text-body-sm text-on-surface-variant">They get an email with a link to set their password. The link works once and expires in 72 hours.</p>}
      </div>
    </Dialog>
  );
}
