import { useCallback, useEffect, useState } from 'react';
import { Dialog, SlideOver } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Input, Select, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api, ApiError, connectorsLabel, type ChargerSku } from '../lib/api';
import { formatINR } from '../lib/format';
import { DealerMaster } from './DealerMaster';

type OemStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED';
type Oem = { id: string; publicId: string; name: string; code: string; invoiceClientCode: string; status: OemStatus; hasLogo: boolean; supportContact: string | null; updatedAt: string; bookingCount?: number };
type ChecklistItem = { key: string; label: string; ok: boolean; detail: string };
type OemDetail = {
  oem: Oem;
  pricing: { surveyAmountPaise: number | null; kitAmountPaise: number | null; gstMode: 'INCLUSIVE' | 'EXCLUSIVE' | null };
  checklist: { ok: boolean; items: ChecklistItem[] };
  counts: { bookings: number; invoices: number; openRequests: number };
  canDelete: boolean;
  invoiceCodeLocked: boolean;
};
type DealerLink = { linkId: string; oemDealerCode: string; active: boolean; dealer: { id: string; name: string; gstin: string | null; city: string | null; state: string | null; pincode: string | null; active: boolean } };
type SkuRow = ChargerSku & { linkId: string | null; linked: boolean; linkActive: boolean };
type GlobalPricing = { surveyAmountPaise: number; kitAmountPaise: number; gstRate: number; gstMode: 'INCLUSIVE' | 'EXCLUSIVE' };

const STATUS_TONE = { DRAFT: 'warning', ACTIVE: 'success', SUSPENDED: 'danger' } as const;
const TABS = [
  { key: 'setup', label: 'Setup', icon: 'tune' },
  { key: 'dealers', label: 'Dealers', icon: 'storefront' },
  { key: 'skus', label: 'Charger SKUs', icon: 'ev_station' },
  { key: 'pricing', label: 'Pricing', icon: 'payments' },
] as const;
type Tab = (typeof TABS)[number]['key'];

const errText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/** Settings → OEMs (Admin): create, set up, unlock or suspend OEMs, and assign dealers, SKUs and prices. */
export function Oems({ globalPricing }: { globalPricing: GlobalPricing }) {
  const [items, setItems] = useState<Oem[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    api<{ items: Oem[] }>('/oems')
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(load, [load]);

  if (selected) {
    return (
      <OemSetup
        id={selected}
        globalPricing={globalPricing}
        onBack={() => {
          setSelected(null);
          load();
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-space-lg">
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}
      <Card>
        <CardHeader
          title="OEMs"
          subtitle="VEHICLE MAKERS • A NEW OEM STARTS AS DRAFT AND IS UNLOCKED WHEN ITS CHECKLIST PASSES"
          accent="cyan"
          aside={
            <Button variant="primary" icon="add" onClick={() => setCreating(true)}>
              Add OEM
            </Button>
          }
        />
        <Table
          head={
            <>
              <Th>OEM</Th>
              <Th>Code</Th>
              <Th>Invoice series</Th>
              <Th align="right">Bookings</Th>
              <Th>Status</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={items?.length === 0 && <EmptyState icon="factory" title="No OEMs yet" />}
        >
          {(items ?? []).map((o) => (
            <Tr key={o.id}>
              <Td>
                <span className="flex items-center gap-2">
                  {o.hasLogo ? <img src={`/api/v1/oems/${o.id}/logo?v=${encodeURIComponent(o.updatedAt)}`} alt="" className="w-7 h-7 rounded object-contain bg-white" /> : <Icon name="factory" className="text-secondary" />}
                  <span className="font-label-ui text-label-ui text-on-surface">{o.name}</span>
                </span>
              </Td>
              <Td className="font-data-mono text-data-mono">{o.code}</Td>
              <Td className="font-data-mono text-data-mono">BB/{o.invoiceClientCode}/…</Td>
              <Td align="right" className="font-data-mono text-data-mono">
                {o.bookingCount ?? 0}
              </Td>
              <Td>
                <StatusChip tone={STATUS_TONE[o.status]}>{o.status}</StatusChip>
              </Td>
              <Td align="right">
                <Button size="sm" variant="soft" icon="settings" onClick={() => setSelected(o.id)}>
                  Set up
                </Button>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
      {creating && (
        <CreateOem
          onClose={() => setCreating(false)}
          onCreated={(o) => {
            setCreating(false);
            setMsg({ ok: true, text: `${o.name} created as DRAFT. Finish the checklist, then unlock it.` });
            load();
            setSelected(o.id);
          }}
        />
      )}
    </div>
  );
}

function CreateOem({ onClose, onCreated }: { onClose: () => void; onCreated: (o: Oem) => void }) {
  const [f, setF] = useState({ name: '', code: '', invoiceClientCode: '', supportContact: '' });
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const e: Record<string, string> = {};
    if (!f.name.trim()) e.name = 'Required';
    if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(f.code.trim())) e.code = '2 to 20 upper-case letters, digits or _ (e.g. HYUNDAI)';
    if (!/^[A-Z]{2,4}$/.test(f.invoiceClientCode.trim())) e.invoiceClientCode = '2 to 4 upper-case letters (e.g. HY)';
    setErr(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      onCreated(await api<Oem>('/oems', { method: 'POST', body: JSON.stringify({ name: f.name.trim(), code: f.code.trim(), invoiceClientCode: f.invoiceClientCode.trim(), supportContact: f.supportContact.trim() || null }) }));
    } catch (ex) {
      setErr({ code: errText(ex, 'Could not create the OEM') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Add OEM"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            Create as DRAFT
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-space-md">
        <Input id="oemName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={err.name} placeholder="Hyundai" />
        <Input id="oemCode" label="Code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} error={err.code} placeholder="HYUNDAI" />
        <Input id="oemClient" label="Invoice client code" required value={f.invoiceClientCode} onChange={(e) => setF({ ...f, invoiceClientCode: e.target.value.toUpperCase() })} error={err.invoiceClientCode} placeholder="HY" />
        <p className="-mt-space-sm font-body-sm text-body-sm text-outline">Invoices will be BB/{f.invoiceClientCode || 'XX'}/{'{FY}'}/0001, with this OEM's own counter.</p>
        <Input id="oemSupport" label="Support contact (optional)" value={f.supportContact} onChange={(e) => setF({ ...f, supportContact: e.target.value })} placeholder="Overrides the global contact in this OEM's emails" />
      </div>
    </Dialog>
  );
}

function OemSetup({ id, globalPricing, onBack }: { id: string; globalPricing: GlobalPricing; onBack: () => void }) {
  const [d, setD] = useState<OemDetail | null>(null);
  const [tab, setTab] = useState<Tab>('setup');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'suspend' | 'delete' | null>(null);

  const load = useCallback(() => {
    api<OemDetail>(`/oems/${id}`)
      .then(setD)
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [id]);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      after ? after() : load();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Failed') });
      load();
    } finally {
      setBusy(false);
    }
  };

  if (!d) return <p className="font-data-mono text-data-mono text-on-surface-variant">{msg?.text ?? 'Loading OEM…'}</p>;
  const o = d.oem;
  return (
    <div className="flex flex-col gap-space-lg">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm">
          <Button variant="ghost" icon="arrow_back" onClick={onBack}>
            OEMs
          </Button>
          {o.hasLogo && <img src={`/api/v1/oems/${o.id}/logo?v=${encodeURIComponent(o.updatedAt)}`} alt="" className="w-9 h-9 rounded object-contain bg-white" />}
          <h2 className="font-headline-sm text-headline-sm text-on-surface">{o.name}</h2>
          <StatusChip tone={STATUS_TONE[o.status]}>{o.status}</StatusChip>
          <span className="font-data-mono text-data-mono text-outline">{o.publicId}</span>
        </div>
        <div className="flex flex-wrap gap-space-xs">
          {o.status !== 'ACTIVE' && (
            <Button variant="primary" icon="lock_open" disabled={busy || !d.checklist.ok} onClick={() => act(() => api(`/oems/${o.id}/unlock`, { method: 'POST' }), `${o.name} is ACTIVE: it can take new bookings.`)}>
              Unlock
            </Button>
          )}
          {o.status === 'ACTIVE' && (
            <Button icon="pause_circle" disabled={busy} onClick={() => setConfirm('suspend')}>
              Suspend
            </Button>
          )}
          {d.canDelete && (
            <Button variant="ghost" icon="delete" disabled={busy} onClick={() => setConfirm('delete')}>
              Delete
            </Button>
          )}
        </div>
      </div>
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}

      <div role="tablist" className="flex flex-wrap gap-1 bg-surface-container-low rounded-xl p-1 w-fit">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={cx('flex items-center gap-1.5 px-space-md py-2 rounded-lg font-label-ui text-label-ui', tab === t.key ? 'bg-surface-container-high text-on-surface' : 'text-on-surface-variant hover:text-on-surface')}
          >
            <Icon name={t.icon} className="text-base" />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'setup' && <SetupTab d={d} busy={busy} act={act} />}
      {tab === 'dealers' && <DealersTab oem={o} onChanged={load} />}
      {tab === 'skus' && <SkusTab oem={o} onChanged={load} />}
      {tab === 'pricing' && <PricingTab d={d} globalPricing={globalPricing} busy={busy} act={act} />}

      {confirm === 'suspend' && (
        <Dialog
          title={`Suspend ${o.name}?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => { setConfirm(null); void act(() => api(`/oems/${o.id}/suspend`, { method: 'POST', body: JSON.stringify({ confirm: true }) }), `${o.name} is suspended.`); }}>
                Suspend
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">No new bookings or payment requests for {o.name} after this.</p>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-2">
            <strong>{d.counts.openRequests}</strong> open payment request(s) stay valid: dealers can still pay them, and payments and refunds complete as usual.
          </p>
        </Dialog>
      )}
      {confirm === 'delete' && (
        <Dialog
          title={`Delete ${o.name}?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button variant="primary" icon="delete" disabled={busy} onClick={() => { setConfirm(null); void act(() => api(`/oems/${o.id}`, { method: 'DELETE' }), `${o.name} deleted.`, onBack); }}>
                Delete
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">{o.name} has no bookings, so it can be deleted with its dealer and SKU links and prices. Dealers and SKUs themselves stay. This is in the audit log.</p>
        </Dialog>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<unknown>, ok: string, after?: () => void) => Promise<void>;

function SetupTab({ d, busy, act }: { d: OemDetail; busy: boolean; act: Act }) {
  const o = d.oem;
  const [f, setF] = useState({ name: o.name, invoiceClientCode: o.invoiceClientCode, supportContact: o.supportContact ?? '' });
  useEffect(() => setF({ name: o.name, invoiceClientCode: o.invoiceClientCode, supportContact: o.supportContact ?? '' }), [o]);
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg">
      <Card className="p-space-lg flex flex-col gap-space-md">
        <span className="font-label-caps text-label-caps text-on-surface-variant">DETAILS</span>
        <Input id="setupName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Input id="setupCode" label="Code" value={o.code} readOnly />
        <Input id="setupClient" label="Invoice client code" required value={f.invoiceClientCode} readOnly={d.invoiceCodeLocked} onChange={(e) => setF({ ...f, invoiceClientCode: e.target.value.toUpperCase() })} />
        <p className="-mt-space-sm font-body-sm text-body-sm text-outline">{d.invoiceCodeLocked ? 'Locked: invoices already use it.' : `Invoices will be BB/${f.invoiceClientCode || 'XX'}/{FY}/0001.`}</p>
        <Input id="setupSupport" label="Support contact (optional)" value={f.supportContact} onChange={(e) => setF({ ...f, supportContact: e.target.value })} placeholder="Empty = the global support contact" />
        <div className="flex justify-end">
          <Button
            variant="primary"
            icon="save"
            disabled={busy}
            onClick={() =>
              act(
                () =>
                  api(`/oems/${o.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ name: f.name.trim(), supportContact: f.supportContact.trim() || null, ...(d.invoiceCodeLocked ? {} : { invoiceClientCode: f.invoiceClientCode.trim() }) }),
                  }),
                'Saved.',
              )
            }
          >
            Save details
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm pt-space-sm">
          <span className="font-label-ui text-label-ui text-on-surface-variant">Logo</span>
          {o.hasLogo && <img src={`/api/v1/oems/${o.id}/logo?v=${encodeURIComponent(o.updatedAt)}`} alt={`${o.name} logo`} className="h-10 rounded bg-white p-1 object-contain" />}
          <label className="inline-flex items-center gap-2 cursor-pointer bg-surface-container hover:bg-surface-container-high rounded-lg px-space-md py-2 font-label-ui text-label-ui text-on-surface">
            <Icon name="upload" className="text-secondary text-base" />
            {o.hasLogo ? 'Replace logo' : 'Upload logo'} (PNG, JPEG or WebP, ≤ 300 KB)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                const b64 = await toBase64(file);
                void act(() => api(`/oems/${o.id}/logo`, { method: 'POST', body: JSON.stringify({ fileName: file.name, contentBase64: b64 }) }), 'Logo saved.');
              }}
            />
          </label>
        </div>
      </Card>
      <Card className="p-space-lg flex flex-col gap-space-sm">
        <span className="font-label-caps text-label-caps text-on-surface-variant">UNLOCK CHECKLIST</span>
        {d.checklist.items.map((i) => (
          <div key={i.key} className="flex items-start gap-space-sm">
            <Icon name={i.ok ? 'check_circle' : 'radio_button_unchecked'} className={i.ok ? 'text-bb-status-available' : 'text-outline'} />
            <div>
              <div className="font-label-ui text-label-ui text-on-surface">{i.label}</div>
              <div className="font-body-sm text-body-sm text-on-surface-variant">{i.detail}</div>
            </div>
          </div>
        ))}
        <p className="font-body-sm text-body-sm text-on-surface-variant pt-space-sm">
          {o.status === 'ACTIVE' ? 'Active: new bookings and payment requests are allowed.' : d.checklist.ok ? 'Ready: use Unlock at the top.' : 'Unlock becomes available when every item is done.'} {d.counts.bookings} booking(s), {d.counts.invoices} invoice(s).
        </p>
      </Card>
    </div>
  );
}

function DealersTab({ oem, onChanged }: { oem: Oem; onChanged: () => void }) {
  const [items, setItems] = useState<DealerLink[] | null>(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [editCode, setEditCode] = useState<DealerLink | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    api<{ items: DealerLink[] }>(`/oems/${oem.id}/dealers${qs}`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [oem.id, q]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const patch = async (l: DealerLink, body: Record<string, unknown>, ok: string) => {
    try {
      await api(`/oems/${oem.id}/dealers/${l.linkId}`, { method: 'PATCH', body: JSON.stringify(body) });
      setMsg({ ok: true, text: ok });
      load();
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Failed') });
    }
  };

  return (
    <div className="flex flex-col gap-space-lg">
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}
      <Card>
        <CardHeader
          title={`${oem.name} dealers`}
          subtitle="ACTIVE HERE = OFFERED ON NEW BOOKING FOR THIS OEM"
          accent="cyan"
          aside={
            <div className="flex flex-wrap gap-space-sm">
              <input aria-label="Search dealers" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, code, GSTIN, city" className="bg-surface-container text-on-surface font-body-sm text-body-sm px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
              <Button variant="primary" icon="person_add" onClick={() => setAdding(true)}>
                Add existing dealers
              </Button>
            </div>
          }
        />
        <Table
          head={
            <>
              <Th>{oem.name} code</Th>
              <Th>Dealer</Th>
              <Th>GSTIN</Th>
              <Th>Status for {oem.name}</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={items?.length === 0 && <EmptyState icon="storefront" title="No dealers for this OEM yet">Add existing dealers, or upload a dealer master below.</EmptyState>}
        >
          {(items ?? []).map((l) => (
            <Tr key={l.linkId}>
              <Td className="font-data-mono text-data-mono text-on-surface">{l.oemDealerCode}</Td>
              <Td>
                <div className="flex flex-col">
                  <span className="font-label-ui text-label-ui text-on-surface">{l.dealer.name}</span>
                  <span className="font-data-mono text-data-mono text-on-surface-variant">{[l.dealer.city, l.dealer.state].filter(Boolean).join(', ') || '—'}</span>
                  {!l.dealer.active && <span className="font-body-sm text-body-sm text-error">Dealer inactive (all OEMs)</span>}
                </div>
              </Td>
              <Td className="font-data-mono text-data-mono">{l.dealer.gstin ?? '—'}</Td>
              <Td>
                <StatusChip tone={l.active ? 'success' : 'muted'}>{l.active ? 'Active' : 'Inactive'}</StatusChip>
              </Td>
              <Td align="right" className="whitespace-nowrap">
                <Button size="sm" variant="ghost" icon="edit" onClick={() => { setEditCode(l); setCode(l.oemDealerCode); }}>
                  Code
                </Button>
                <Button size="sm" variant="soft" onClick={() => patch(l, { active: !l.active }, `${l.dealer.name} is now ${l.active ? 'inactive' : 'active'} for ${oem.name}.`)}>
                  {l.active ? 'Deactivate' : 'Activate'}
                </Button>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>

      <DealerMaster
        oem={{ id: oem.id, name: oem.name }}
        onImported={() => {
          load();
          onChanged();
        }}
      />

      {adding && (
        <AddDealers
          oem={oem}
          onClose={() => setAdding(false)}
          onAdded={(n) => {
            setAdding(false);
            setMsg({ ok: true, text: `${n} dealer(s) linked to ${oem.name}.` });
            load();
            onChanged();
          }}
        />
      )}
      {editCode && (
        <Dialog
          title={`${oem.name} code for ${editCode.dealer.name}`}
          onClose={() => setEditCode(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditCode(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => { const l = editCode; setEditCode(null); void patch(l, { oemDealerCode: code.trim() }, 'Code saved.'); }}>
                Save
              </Button>
            </>
          }
        >
          <Input id="linkCode" label="Dealer code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
        </Dialog>
      )}
    </div>
  );
}

type SearchDealer = { id: string; name: string; gstin: string | null; city: string | null; state: string | null; active: boolean; oems: { oemId: string; oemName: string; dealerCode: string }[] };

/** Search every dealer in the system (name, GSTIN, city), pick several and give each this OEM's code. */
function AddDealers({ oem, onClose, onAdded }: { oem: Oem; onClose: () => void; onAdded: (n: number) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<SearchDealer[]>([]);
  const [picked, setPicked] = useState<Record<string, { name: string; code: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ status: 'active', ...(q.trim() ? { q: q.trim() } : {}) });
      api<{ items: SearchDealer[] }>(`/dealer-master?${qs}`)
        .then((r) => setFound(r.items))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const ids = Object.keys(picked);
  const save = async () => {
    if (ids.some((id) => !picked[id]!.code.trim())) return setError('Enter a dealer code for every selected dealer');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ linked: number }>(`/oems/${oem.id}/dealers`, { method: 'POST', body: JSON.stringify({ items: ids.map((dealerId) => ({ dealerId, oemDealerCode: picked[dealerId]!.code.trim() })) }) });
      onAdded(r.linked);
    } catch (e) {
      setError(errText(e, 'Could not add the dealers'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlideOver
      title={`Add existing dealers to ${oem.name}`}
      subtitle="The same dealership (same GSTIN) is reused, not copied. Enter the code this OEM uses for each dealer."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="person_add" disabled={busy || ids.length === 0} onClick={save}>
            Add {ids.length || ''} dealer(s)
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-space-sm">
        <Input id="addDealerSearch" label="Search all dealers" icon="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, GSTIN or city" />
        {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
        {found.map((dl) => {
          const already = dl.oems.find((x) => x.oemId === oem.id);
          const sel = picked[dl.id];
          return (
            <div key={dl.id} className={cx('rounded-lg p-space-sm flex flex-col gap-1', sel ? 'bg-surface-container-high' : 'bg-surface-container')}>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  disabled={!!already}
                  checked={!!sel}
                  onChange={(e) =>
                    setPicked((p) => {
                      const next = { ...p };
                      if (e.target.checked) next[dl.id] = { name: dl.name, code: '' };
                      else delete next[dl.id];
                      return next;
                    })
                  }
                />
                <span className="flex flex-col">
                  <span className="font-label-ui text-label-ui text-on-surface">{dl.name}</span>
                  <span className="font-data-mono text-data-mono text-on-surface-variant">
                    {dl.gstin ?? '—'} • {[dl.city, dl.state].filter(Boolean).join(', ') || '—'}
                  </span>
                  <span className="font-body-sm text-body-sm text-outline">{already ? `Already with ${oem.name} (${already.dealerCode})` : dl.oems.length ? `With ${dl.oems.map((x) => `${x.oemName} (${x.dealerCode})`).join(', ')}` : 'Not linked to any OEM'}</span>
                </span>
              </label>
              {sel && <Input id={`code-${dl.id}`} label={`${oem.name} dealer code`} required value={sel.code} onChange={(e) => setPicked((p) => ({ ...p, [dl.id]: { ...sel, code: e.target.value.toUpperCase() } }))} />}
            </div>
          );
        })}
      </div>
    </SlideOver>
  );
}

function SkusTab({ oem, onChanged }: { oem: Oem; onChanged: () => void }) {
  const [items, setItems] = useState<SkuRow[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => {
    api<{ items: SkuRow[] }>(`/oems/${oem.id}/charger-skus`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [oem.id]);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      load();
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Failed') });
    }
  };
  return (
    <Card>
      <CardHeader title={`${oem.name} charger SKUs`} subtitle="PICK FROM THE SKU MASTER (SETTINGS → CHARGER SKUS) • ONLY ENABLED SKUS APPEAR ON NEW BOOKING" accent="cyan" />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <Table
        head={
          <>
            <Th>SKU code</Th>
            <Th>Model name</Th>
            <Th>Connectors</Th>
            <Th>Master</Th>
            <Th>For {oem.name}</Th>
            <Th align="right">Action</Th>
          </>
        }
        empty={items?.length === 0 && <EmptyState icon="ev_station" title="No SKUs in the master yet" />}
      >
        {(items ?? []).map((s) => (
          <Tr key={s.id}>
            <Td className="font-data-mono text-data-mono text-on-surface">{s.skuCode}</Td>
            <Td>{s.modelName}</Td>
            <Td className="font-body-sm text-body-sm">{connectorsLabel(s.connectors)}</Td>
            <Td>
              <StatusChip tone={s.active ? 'success' : 'muted'}>{s.active ? 'Active' : 'Inactive'}</StatusChip>
            </Td>
            <Td>{s.linked ? <StatusChip tone={s.linkActive ? 'success' : 'muted'}>{s.linkActive ? 'Enabled' : 'Disabled'}</StatusChip> : <span className="font-body-sm text-body-sm text-outline">Not added</span>}</Td>
            <Td align="right">
              {!s.linked ? (
                <Button size="sm" variant="soft" icon="add" onClick={() => run(() => api(`/oems/${oem.id}/charger-skus`, { method: 'POST', body: JSON.stringify({ chargerSkuIds: [s.id] }) }), `${s.skuCode} added to ${oem.name}.`)}>
                  Add
                </Button>
              ) : (
                <Button size="sm" variant="soft" onClick={() => run(() => api(`/oems/${oem.id}/charger-skus/${s.linkId}`, { method: 'PATCH', body: JSON.stringify({ active: !s.linkActive }) }), `${s.skuCode} ${s.linkActive ? 'disabled' : 'enabled'} for ${oem.name}.`)}>
                  {s.linkActive ? 'Disable' : 'Enable'}
                </Button>
              )}
            </Td>
          </Tr>
        ))}
      </Table>
    </Card>
  );
}

function PricingTab({ d, globalPricing, busy, act }: { d: OemDetail; globalPricing: GlobalPricing; busy: boolean; act: Act }) {
  const rupees = (p: number | null) => (p == null ? '' : String(p / 100));
  const [survey, setSurvey] = useState(rupees(d.pricing.surveyAmountPaise));
  const [kit, setKit] = useState(rupees(d.pricing.kitAmountPaise));
  const [mode, setMode] = useState<'' | 'INCLUSIVE' | 'EXCLUSIVE'>(d.pricing.gstMode ?? '');
  const [err, setErr] = useState<string | null>(null);
  const paise = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100));
  const save = () => {
    const s = paise(survey);
    const k = paise(kit);
    if ([s, k].some((x) => x != null && !(Number.isFinite(x) && x > 0))) return setErr('Enter amounts in rupees, more than 0');
    setErr(null);
    void act(() => api(`/oems/${d.oem.id}/pricing`, { method: 'PUT', body: JSON.stringify({ surveyAmountPaise: s, kitAmountPaise: k, gstMode: mode || null }) }), 'Pricing saved. It applies to new bookings and requests only.');
  };
  return (
    <Card className="p-space-lg flex flex-col gap-space-md max-w-2xl">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{d.oem.name.toUpperCase()} PRICING</span>
      <p className="font-body-sm text-body-sm text-on-surface-variant">
        Empty = the global default ({formatINR(globalPricing.surveyAmountPaise)} survey, {formatINR(globalPricing.kitAmountPaise)} kit, GST {globalPricing.gstMode.toLowerCase()}). The GST rate ({globalPricing.gstRate}%) and company GST details stay global. Unlocking needs both amounts set here.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-space-md">
        <Input id="pSurvey" label="Survey amount (₹)" inputMode="decimal" value={survey} onChange={(e) => setSurvey(e.target.value)} placeholder={String(globalPricing.surveyAmountPaise / 100)} />
        <Input id="pKit" label="Installation Kit amount (₹)" inputMode="decimal" value={kit} onChange={(e) => setKit(e.target.value)} placeholder={String(globalPricing.kitAmountPaise / 100)} />
        <Select id="pMode" label="GST mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="">Global ({globalPricing.gstMode.toLowerCase()})</option>
          <option value="INCLUSIVE">Inclusive</option>
          <option value="EXCLUSIVE">Exclusive</option>
        </Select>
      </div>
      {err && <p className="font-body-sm text-body-sm text-error">{err}</p>}
      <div className="flex justify-end">
        <Button variant="primary" icon="save" disabled={busy} onClick={save}>
          Save pricing
        </Button>
      </div>
    </Card>
  );
}
