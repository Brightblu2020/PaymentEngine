import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Dialog } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Input, Select, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api, ApiError, connectorsLabel, type ChargerSku } from '../lib/api';
import { formatDateTime, formatINR } from '../lib/format';
import { DealerMaster } from './DealerMaster';
import { useAuth } from '../lib/auth';
import { EmailSettings, type EmailData } from './EmailSettings';

type OemStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED';
type Oem = {
  id: string;
  publicId: string;
  name: string;
  code: string;
  invoiceClientCode: string;
  status: OemStatus;
  hasLogo: boolean;
  supportContact: string | null;
  emailSenderName: string | null;
  emailShowLogo: boolean;
  updatedAt: string;
  bookingCount?: number;
};
type ChecklistItem = { key: string; label: string; ok: boolean; detail: string };
type OemDetail = {
  oem: Oem;
  pricing: { surveyAmountPaise: number | null; kitAmountPaise: number | null; gstMode: 'INCLUSIVE' | 'EXCLUSIVE' | null };
  checklist: { ok: boolean; items: ChecklistItem[] };
  counts: { bookings: number; invoices: number; openRequests: number };
  canDelete: boolean;
  invoiceCodeLocked: boolean;
};
type SkuRow = ChargerSku & { linkId: string | null; linked: boolean; linkActive: boolean };

const STATUS_TONE = { DRAFT: 'warning', ACTIVE: 'success', SUSPENDED: 'danger' } as const;
/** OEM settings tabs; the new-OEM wizard walks through the same steps, then the unlock review. */
const TABS = [
  { key: 'profile', label: 'Profile', icon: 'badge', perm: 'settings.oems' },
  { key: 'pricing', label: 'Pricing', icon: 'payments', perm: 'settings.pricing' },
  { key: 'invoice', label: 'Invoice numbering', icon: 'tag', perm: 'settings.invoice_format' },
  { key: 'email', label: 'Email templates', icon: 'mail', perm: 'settings.email_templates' },
  { key: 'dealers', label: 'Dealers', icon: 'storefront', perm: 'settings.dealers' },
  { key: 'skus', label: 'Charger SKUs', icon: 'ev_station', perm: 'settings.oems' },
  { key: 'users', label: 'Users', icon: 'group', perm: 'settings.users' },
] as const;
type Tab = (typeof TABS)[number]['key'] | 'unlock';

const errText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
const logoUrl = (o: Oem) => `/api/v1/oems/${o.id}/logo?v=${encodeURIComponent(o.updatedAt)}`;
function Banner({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>;
}

/* ---------------------------------------------------------------- OEM list (Global settings → OEMs) */

/** Global settings → OEMs (Admin): the list and "Add OEM", which starts the setup wizard. */
export function Oems() {
  const navigate = useNavigate();
  const [items, setItems] = useState<Oem[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api<{ items: Oem[] }>('/oems')
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);

  return (
    <div className="flex flex-col gap-space-lg">
      <Banner msg={msg} />
      <Card>
        <CardHeader
          title="OEMs"
          subtitle="OPEN AN OEM FOR ITS SETTINGS • A NEW OEM STARTS AS DRAFT AND IS UNLOCKED WHEN ITS CHECKLIST PASSES"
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
              <Th>Invoice client</Th>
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
                  {o.hasLogo ? <img src={logoUrl(o)} alt="" className="w-7 h-7 rounded object-contain bg-white" /> : <Icon name="factory" className="text-secondary" />}
                  <span className="font-label-ui text-label-ui text-on-surface">{o.name}</span>
                </span>
              </Td>
              <Td className="font-data-mono text-data-mono">{o.code}</Td>
              <Td className="font-data-mono text-data-mono">{o.invoiceClientCode}</Td>
              <Td align="right" className="font-data-mono text-data-mono">
                {o.bookingCount ?? 0}
              </Td>
              <Td>
                <StatusChip tone={STATUS_TONE[o.status]}>{o.status}</StatusChip>
              </Td>
              <Td align="right">
                <Link to={`/settings/oems/${o.id}${o.status === 'DRAFT' ? '?setup=1' : ''}`}>
                  <Button size="sm" variant="soft" icon={o.status === 'DRAFT' ? 'checklist' : 'settings'}>
                    {o.status === 'DRAFT' ? 'Continue setup' : 'OEM settings'}
                  </Button>
                </Link>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
      {creating && <CreateOem onClose={() => setCreating(false)} onCreated={(o) => navigate(`/settings/oems/${o.id}?setup=1`)} />}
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
      title="Add OEM (step 1: profile)"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            Create as DRAFT and continue
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-space-md">
        <Input id="oemName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={err.name} placeholder="Hyundai" />
        <Input id="oemCode" label="Code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} error={err.code} placeholder="HYUNDAI" />
        <Input id="oemClient" label="Invoice client code" required value={f.invoiceClientCode} onChange={(e) => setF({ ...f, invoiceClientCode: e.target.value.toUpperCase() })} error={err.invoiceClientCode} placeholder="HY" />
        <p className="-mt-space-sm font-body-sm text-body-sm text-outline">{'{CLIENT}'} in the invoice number. The OEM starts with the pattern BB/{f.invoiceClientCode || 'XX'}/{'{FY}'}/0001 and copies of the default email templates.</p>
        <Input id="oemSupport" label="Support contact (optional)" value={f.supportContact} onChange={(e) => setF({ ...f, supportContact: e.target.value })} placeholder="Overrides the global contact in this OEM's emails" />
      </div>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- OEM settings page (/settings/oems/:id) */

type Act = (fn: () => Promise<unknown>, ok: string, after?: () => void) => Promise<void>;

/**
 * OEM settings (Admin): Profile · Pricing · Invoice numbering · Email templates · Dealers · Charger SKUs · Users.
 * With ?setup=1 it is the new-OEM wizard: the same steps in order, then a review with the unlock checklist.
 */
export function OemSettings() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const wizard = params.get('setup') === '1';
  const { can } = useAuth();
  // Each OEM settings tab needs its own permission (Step 5i).
  const tabs = TABS.filter((t) => can(t.perm));
  const tab: Tab = params.get('tab') === 'unlock' || tabs.some((t) => t.key === params.get('tab')) ? (params.get('tab') as Tab) : (tabs[0]?.key ?? 'profile');
  const setTab = (t: Tab) => setParams({ ...(wizard ? { setup: '1' } : {}), tab: t }, { replace: true });
  const [d, setD] = useState<OemDetail | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'suspend' | 'delete' | null>(null);

  const load = useCallback(() => {
    api<OemDetail>(`/oems/${id}`)
      .then(setD)
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [id]);
  useEffect(load, [load]);

  const act: Act = async (fn, ok, after) => {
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

  if (!d) return <p className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">{msg?.text ?? 'Loading OEM…'}</p>;
  const o = d.oem;
  const steps: Tab[] = [...tabs.map((t) => t.key), 'unlock'];
  const stepIndex = steps.indexOf(tab);
  const unlock = () => act(() => api(`/oems/${o.id}/unlock`, { method: 'POST' }), `${o.name} is ACTIVE: it can take new bookings.`, () => (wizard ? navigate(`/settings/oems/${o.id}`, { replace: true }) : load()));

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm">
          <Link to="/settings?tab=oems">
            <Button variant="ghost" icon="arrow_back">
              OEMs
            </Button>
          </Link>
          {o.hasLogo && <img src={logoUrl(o)} alt="" className="w-9 h-9 rounded object-contain bg-white" />}
          <h1 className="font-headline-sm text-headline-sm text-on-surface">{wizard ? `Set up ${o.name}` : `${o.name} settings`}</h1>
          <StatusChip tone={STATUS_TONE[o.status]}>{o.status}</StatusChip>
          <span className="font-data-mono text-data-mono text-outline">{o.publicId}</span>
        </div>
        <div className="flex flex-wrap gap-space-xs">
          {o.status !== 'ACTIVE' && (
            <Button variant="primary" icon="lock_open" disabled={busy || !d.checklist.ok} onClick={unlock}>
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
      <Banner msg={msg} />

      {wizard ? (
        <ol className="flex flex-wrap gap-1" aria-label="Setup steps">
          {steps.map((s, i) => {
            const label = s === 'unlock' ? 'Review & unlock' : TABS.find((t) => t.key === s)!.label;
            return (
              <li key={s}>
                <button
                  onClick={() => setTab(s)}
                  aria-current={tab === s ? 'step' : undefined}
                  className={cx('flex items-center gap-1.5 px-space-md py-2 rounded-lg font-label-ui text-label-ui', tab === s ? 'bg-primary-container text-on-primary-container' : i < stepIndex ? 'bg-surface-container-high text-on-surface' : 'bg-surface-container-low text-on-surface-variant')}
                >
                  <span className="font-data-mono text-data-mono">{i + 1}</span>
                  {label}
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <div role="tablist" className="flex flex-wrap gap-1 bg-surface-container-low rounded-xl p-1 w-fit">
          {tabs.map((t) => (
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
      )}

      {tab === 'profile' && <ProfileTab d={d} busy={busy} act={act} />}
      {tab === 'pricing' && <PricingTab d={d} busy={busy} act={act} />}
      {tab === 'invoice' && <InvoiceTab oem={o} onChanged={load} />}
      {tab === 'email' && <EmailTab oem={o} onChanged={load} />}
      {tab === 'dealers' && <DealerMaster oem={o} onImported={load} />}
      {tab === 'skus' && <SkusTab oem={o} onChanged={load} />}
      {tab === 'users' && <UsersTab oem={o} />}
      {tab === 'unlock' && <Checklist d={d} />}

      {wizard && (
        <div className="flex justify-between">
          <Button variant="ghost" icon="arrow_back" disabled={stepIndex <= 0} onClick={() => setTab(steps[stepIndex - 1]!)}>
            Back
          </Button>
          {tab === 'unlock' ? (
            <Button variant="primary" icon="lock_open" disabled={busy || !d.checklist.ok || o.status === 'ACTIVE'} onClick={unlock}>
              Unlock {o.name}
            </Button>
          ) : (
            <Button variant="primary" icon="arrow_forward" onClick={() => setTab(steps[stepIndex + 1]!)}>
              Next
            </Button>
          )}
        </div>
      )}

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
              <Button variant="primary" icon="delete" disabled={busy} onClick={() => { setConfirm(null); void act(() => api(`/oems/${o.id}`, { method: 'DELETE' }), `${o.name} deleted.`, () => navigate('/settings?tab=oems')); }}>
                Delete
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">{o.name} has no bookings, so it can be deleted with its dealers, SKU links, prices, invoice numbering and email templates. An OEM with users cannot be deleted; suspend it instead. This is in the audit log.</p>
        </Dialog>
      )}
    </div>
  );
}

function Checklist({ d }: { d: OemDetail }) {
  const o = d.oem;
  return (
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
        {o.status === 'ACTIVE' ? 'Active: new bookings and payment requests are allowed.' : d.checklist.ok ? 'Ready: use Unlock.' : 'Unlock becomes available when every item is done.'} {d.counts.bookings} booking(s), {d.counts.invoices} invoice(s).
      </p>
    </Card>
  );
}

function ProfileTab({ d, busy, act }: { d: OemDetail; busy: boolean; act: Act }) {
  const o = d.oem;
  const [f, setF] = useState({ name: o.name, invoiceClientCode: o.invoiceClientCode, supportContact: o.supportContact ?? '' });
  useEffect(() => setF({ name: o.name, invoiceClientCode: o.invoiceClientCode, supportContact: o.supportContact ?? '' }), [o]);
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg">
      <Card className="p-space-lg flex flex-col gap-space-md">
        <span className="font-label-caps text-label-caps text-on-surface-variant">PROFILE</span>
        <Input id="setupName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Input id="setupCode" label="Code" value={o.code} readOnly />
        <Input id="setupClient" label="Invoice client code ({CLIENT})" required value={f.invoiceClientCode} readOnly={d.invoiceCodeLocked} onChange={(e) => setF({ ...f, invoiceClientCode: e.target.value.toUpperCase() })} />
        <p className="-mt-space-sm font-body-sm text-body-sm text-outline">{d.invoiceCodeLocked ? 'Locked: invoices already use it.' : 'Used by {CLIENT} in the invoice pattern (Invoice numbering tab).'}</p>
        <Input id="setupSupport" label="Support contact (email footer, optional)" value={f.supportContact} onChange={(e) => setF({ ...f, supportContact: e.target.value })} placeholder="Empty = the global support contact" />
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
            Save profile
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm pt-space-sm">
          <span className="font-label-ui text-label-ui text-on-surface-variant">Logo</span>
          {o.hasLogo && <img src={logoUrl(o)} alt={`${o.name} logo`} className="h-10 rounded bg-white p-1 object-contain" />}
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
      <Checklist d={d} />
    </div>
  );
}

function PricingTab({ d, busy, act }: { d: OemDetail; busy: boolean; act: Act }) {
  const rupees = (p: number | null) => (p == null ? '' : String(p / 100));
  const [survey, setSurvey] = useState(rupees(d.pricing.surveyAmountPaise));
  const [kit, setKit] = useState(rupees(d.pricing.kitAmountPaise));
  const [mode, setMode] = useState<'INCLUSIVE' | 'EXCLUSIVE'>(d.pricing.gstMode ?? 'INCLUSIVE');
  const [err, setErr] = useState<string | null>(null);
  const save = () => {
    const s = Math.round(Number(survey) * 100);
    const k = Math.round(Number(kit) * 100);
    if (![s, k].every((x) => Number.isFinite(x) && x > 0)) return setErr('Enter both amounts in rupees, more than 0');
    setErr(null);
    void act(() => api(`/oems/${d.oem.id}/pricing`, { method: 'PUT', body: JSON.stringify({ surveyAmountPaise: s, kitAmountPaise: k, gstMode: mode }) }), 'Pricing saved. It applies to new bookings and requests only.');
  };
  const set = d.pricing.surveyAmountPaise != null && d.pricing.kitAmountPaise != null;
  return (
    <Card className="p-space-lg flex flex-col gap-space-md max-w-2xl">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{d.oem.name.toUpperCase()} PRICING</span>
      <p className="font-body-sm text-body-sm text-on-surface-variant">
        Required to unlock. There are no global amounts: every OEM has its own. The GST rate and company GST details stay global (Global settings → Company & GST). Requests keep the amount, rate and mode they were sent with.
        {set && ` Now: ${formatINR(d.pricing.surveyAmountPaise!)} survey, ${formatINR(d.pricing.kitAmountPaise!)} kit.`}
      </p>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-space-md">
        <Input id="pSurvey" label="Survey amount (₹)" required inputMode="decimal" value={survey} onChange={(e) => setSurvey(e.target.value)} placeholder="1770" />
        <Input id="pKit" label="Installation Kit amount (₹)" required inputMode="decimal" value={kit} onChange={(e) => setKit(e.target.value)} placeholder="57230" />
        <Select id="pMode" label="GST mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="INCLUSIVE">GST included (default)</option>
          <option value="EXCLUSIVE">GST on top</option>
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

type InvoiceSettings = {
  pattern: string | null;
  version: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
  brand: string;
  client: string;
  currentFy: string;
  nextNumber: string | null;
  check: { ok: boolean; errors: string[]; example: string; maxLength: number } | null;
  otherOems: { name: string; pattern: string; client: string }[];
};
const TOKEN = /\{(BRAND|CLIENT|FY|SEQ:(\d))\}/g;
const render = (p: string, v: { brand: string; client: string; fy: string; seq: number }) =>
  p.replace(TOKEN, (_m, tok: string, n?: string) => (tok === 'BRAND' ? v.brand : tok === 'CLIENT' ? v.client : tok === 'FY' ? v.fy : String(v.seq).padStart(Number(n), '0')));

/** Pattern with {BRAND} {CLIENT} {FY} {SEQ:n}; the server also checks it can never produce another OEM's number. */
function InvoiceTab({ oem, onChanged }: { oem: Oem; onChanged: () => void }) {
  const [s, setS] = useState<InvoiceSettings | null>(null);
  const [pattern, setPattern] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<InvoiceSettings>(`/oems/${oem.id}/invoice-settings`)
      .then((r) => {
        setS(r);
        setPattern(r.pattern ?? '{BRAND}/{CLIENT}/{FY}/{SEQ:4}');
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [oem.id]);

  const local = useMemo(() => {
    if (!s) return null;
    const errors: string[] = [];
    const seq = [...pattern.matchAll(/\{SEQ:(\d)\}/g)];
    if (seq.length !== 1) errors.push('Needs exactly one {SEQ:n}');
    if (!pattern.includes('{FY}')) errors.push('Needs {FY}');
    const fixed = pattern.replace(TOKEN, '');
    if (/[{}]/.test(fixed)) errors.push('Unknown token');
    else if (!/^[A-Za-z0-9/_-]*$/.test(fixed)) errors.push('Fixed text: letters, digits, / - _ only');
    if (!pattern.includes('{CLIENT}') && !/[A-Za-z0-9]/.test(fixed)) errors.push('Add {CLIENT} or fixed text unique to this OEM');
    const digits = Number(seq[0]?.[1] ?? 0);
    const longest = render(pattern, { brand: s.brand, client: s.client, fy: s.currentFy, seq: digits ? 10 ** digits - 1 : 0 });
    if (longest.length > 16) errors.push(`Too long: ${longest.length} characters (max 16)`);
    return { errors, example: render(pattern, { brand: s.brand, client: s.client, fy: s.currentFy, seq: 1 }), length: longest.length };
  }, [pattern, s]);

  if (!s || !local) return <p className="font-data-mono text-data-mono text-on-surface-variant">{msg?.text ?? 'Loading…'}</p>;
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<InvoiceSettings>(`/oems/${oem.id}/invoice-settings`, { method: 'PUT', body: JSON.stringify({ pattern: pattern.trim() }) });
      setS(r);
      setMsg({ ok: true, text: `Saved (version ${r.version}). New invoices use it; the ${r.currentFy} counter continues.` });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Could not save') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[2fr_1fr] gap-space-lg">
      <Card className="p-space-lg flex flex-col gap-space-md">
        <div className="flex items-center justify-between">
          <span className="font-label-caps text-label-caps text-on-surface-variant">{oem.name.toUpperCase()} INVOICE NUMBERING</span>
          {s.version != null && <StatusChip tone="primary">VERSION {s.version}</StatusChip>}
        </div>
        <Banner msg={msg} />
        <Input id="invPattern" label="Pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} error={local.errors[0]} />
        <div className="flex flex-wrap gap-1">
          {['{BRAND}', '{CLIENT}', '{FY}', '{SEQ:4}', '/', '-'].map((t) => (
            <button key={t} type="button" onClick={() => setPattern((p) => p + t)} className="px-2 py-0.5 rounded bg-surface-container-high text-secondary font-data-mono text-data-mono">
              {t}
            </button>
          ))}
        </div>
        <div className="bg-surface-container-lowest rounded-xl p-space-md font-data-mono text-data-mono text-on-surface flex flex-col gap-1">
          <span className="font-label-caps text-label-caps text-secondary">PREVIEW (FY {s.currentFy})</span>
          <span>First number: {local.example}</span>
          <span className={local.length > 16 ? 'text-error' : 'text-on-surface-variant'}>Longest: {local.length} / 16 characters</span>
          {s.nextNumber && <span className="text-on-surface-variant">Next with the saved pattern: {s.nextNumber}</span>}
          <span className="text-on-surface-variant">
            {'{BRAND}'} = {s.brand} (global) • {'{CLIENT}'} = {s.client} (Profile)
          </span>
        </div>
        {local.errors.length > 1 && (
          <ul className="font-body-sm text-body-sm text-error">
            {local.errors.slice(1).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        <p className="font-body-sm text-body-sm text-on-surface-variant">A change applies to new invoices only. The counter per FY never resets on a change and restarts on 1 April. All invoices go out under BrightBlu's one GSTIN, so the server rejects a pattern that could produce another OEM's number.</p>
        <div className="flex justify-end">
          <Button variant="primary" icon="save" disabled={busy || local.errors.length > 0 || pattern.trim() === s.pattern} onClick={save}>
            Save pattern
          </Button>
        </div>
        {s.updatedAt && (
          <span className="font-data-mono text-data-mono text-outline">
            Last change {formatDateTime(s.updatedAt)}
            {s.updatedBy ? ` by ${s.updatedBy}` : ''}
          </span>
        )}
      </Card>
      <Card className="p-space-lg flex flex-col gap-space-sm">
        <span className="font-label-caps text-label-caps text-on-surface-variant">OTHER OEMS (MUST NOT OVERLAP)</span>
        {s.otherOems.length === 0 ? (
          <p className="font-body-sm text-body-sm text-outline">No other OEMs.</p>
        ) : (
          s.otherOems.map((x) => (
            <div key={x.name} className="flex flex-col">
              <span className="font-label-ui text-label-ui text-on-surface">{x.name}</span>
              <span className="font-data-mono text-data-mono text-on-surface-variant">
                {x.pattern} → {render(x.pattern, { brand: s.brand, client: x.client, fy: s.currentFy, seq: 1 })}
              </span>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}

function EmailTab({ oem, onChanged }: { oem: Oem; onChanged: () => void }) {
  const [data, setData] = useState<EmailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<EmailData>(`/oems/${oem.id}/email`)
        .then(setData)
        .catch((e: Error) => setError(e.message)),
    [oem.id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <p className="font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</p>;
  return (
    <EmailSettings
      key={oem.updatedAt}
      email={data}
      oem={oem}
      onSaved={async () => {
        await load();
        onChanged();
      }}
    />
  );
}

function SkusTab({ oem, onChanged }: { oem: Oem; onChanged: () => void }) {
  const [items, setItems] = useState<SkuRow[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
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
      setPicked([]);
      load();
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Failed') });
    }
  };
  const needle = q.trim().toLowerCase();
  const shown = (items ?? []).filter((s) => !needle || `${s.skuCode} ${s.modelName} ${s.chargerType}`.toLowerCase().includes(needle));
  return (
    <Card>
      <CardHeader
        title={`${oem.name} charger SKUs`}
        subtitle="PICK FROM THE SKU MASTER (GLOBAL SETTINGS) • ONLY ENABLED SKUS APPEAR ON NEW BOOKING • A SKU INACTIVE IN THE MASTER IS HIDDEN FOR EVERY OEM"
        accent="cyan"
        aside={
          <div className="flex flex-wrap gap-space-sm">
            <div className="relative">
              <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
              <input aria-label="Search SKUs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="SKU code, model, type" className="bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
            </div>
            <Button variant="primary" icon="add" disabled={picked.length === 0} onClick={() => run(() => api(`/oems/${oem.id}/charger-skus`, { method: 'POST', body: JSON.stringify({ chargerSkuIds: picked }) }), `${picked.length} SKU(s) added to ${oem.name}.`)}>
              Add selected ({picked.length})
            </Button>
          </div>
        }
      />
      {msg && <p className={cx('px-space-lg pt-space-sm font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      <Table
        head={
          <>
            <Th>
              <span className="sr-only">Select</span>
            </Th>
            <Th>SKU code</Th>
            <Th>Model name</Th>
            <Th>Connectors</Th>
            <Th>Master</Th>
            <Th>For {oem.name}</Th>
            <Th align="right">Action</Th>
          </>
        }
        empty={items && shown.length === 0 && <EmptyState icon="ev_station" title={items.length ? 'No SKUs match' : 'No SKUs in the master yet'} />}
      >
        {shown.map((s) => (
          <Tr key={s.id}>
            <Td>
              {!s.linked && s.active && (
                <input type="checkbox" aria-label={`Select ${s.skuCode}`} checked={picked.includes(s.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))} />
              )}
            </Td>
            <Td className="font-data-mono text-data-mono text-on-surface">{s.skuCode}</Td>
            <Td>{s.modelName}</Td>
            <Td className="font-body-sm text-body-sm">{connectorsLabel(s.connectors)}</Td>
            <Td>
              <StatusChip tone={s.active ? 'success' : 'muted'}>{s.active ? 'Active' : 'Inactive'}</StatusChip>
            </Td>
            <Td>{s.linked ? <StatusChip tone={s.linkActive ? 'success' : 'muted'}>{s.linkActive ? 'Enabled' : 'Disabled'}</StatusChip> : <span className="font-body-sm text-body-sm text-outline">Not added</span>}</Td>
            <Td align="right">
              {s.linked && (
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

type OemUser = { id: string; email: string; name: string; role: string; active: boolean; lastLoginAt: string | null; createdAt: string };

/** OEM settings → Users: the OEM's read-only users (OEM_USER), managed only by the BrightBlu Admin. */
function UsersTab({ oem }: { oem: Oem }) {
  const [items, setItems] = useState<OemUser[] | null>(null);
  const [inviting, setInviting] = useState(false);
  const [f, setF] = useState({ email: '', name: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<{ items: OemUser[] }>(`/oems/${oem.id}/users`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [oem.id]);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      load();
      return true;
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Failed') });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader
        title={`${oem.name} users`}
        subtitle="READ-ONLY • THEY SEE ONLY THIS OEM: DASHBOARD, BOOKINGS, INVOICES, REFUNDS, REPORTS • OEM ADMIN IS ON HOLD"
        accent="cyan"
        aside={
          <Button variant="primary" icon="person_add" onClick={() => setInviting(true)}>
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
            <Th>Last sign-in</Th>
            <Th>Status</Th>
            <Th align="right">Action</Th>
          </>
        }
        empty={items?.length === 0 && <EmptyState icon="group" title={`No ${oem.name} users yet`} />}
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
              <StatusChip tone="info">READ ONLY</StatusChip>
            </Td>
            <Td className="font-data-mono text-data-mono text-on-surface-variant">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</Td>
            <Td>
              <StatusChip tone={u.active ? 'success' : 'muted'}>{u.active ? 'Active' : 'Inactive'}</StatusChip>
            </Td>
            <Td align="right">
              <Button size="sm" variant="soft" disabled={busy} onClick={() => run(() => api(`/oems/${oem.id}/users/${u.id}`, { method: 'PATCH', body: JSON.stringify({ active: !u.active }) }), `${u.name} is now ${u.active ? 'inactive' : 'active'}.`)}>
                {u.active ? 'Deactivate' : 'Activate'}
              </Button>
            </Td>
          </Tr>
        ))}
      </Table>
      {inviting && (
        <Dialog
          title={`Invite a ${oem.name} user`}
          onClose={() => setInviting(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setInviting(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={busy || !f.email.trim() || !f.name.trim()}
                onClick={async () => {
                  if (await run(() => api(`/oems/${oem.id}/users`, { method: 'POST', body: JSON.stringify({ email: f.email.trim(), name: f.name.trim() }) }), `${f.name.trim()} invited. In test mode they sign in with the test password.`)) {
                    setInviting(false);
                    setF({ email: '', name: '' });
                  }
                }}
              >
                Invite
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-space-md">
            <Input id="ouEmail" label="Email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder={`name@${oem.code.toLowerCase()}.example`} />
            <Input id="ouName" label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <p className="font-body-sm text-body-sm text-on-surface-variant">The user gets read-only access to {oem.name} only. They cannot create bookings, send requests, refund, or change settings.</p>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
