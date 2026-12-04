import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { SlideOver } from '../components/payments';
import { Button, Card, EmptyState, Icon, Input, KpiTile, PageHeader, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx, type ChipTone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, formatINR } from '../lib/format';
import { useOem } from '../lib/oem';

/*
 * Step 7b: Warranty Tracker. Staff and OEM users at /warranty (API /warranties); dealer users at /dealer/warranty
 * (API /dealer/warranties, their own dealer only, view only). Status and days left come from the API (IST).
 */

type WStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'NOT_STARTED';
type Row = {
  bookingId: string;
  publicId: string;
  oemBookingId: string;
  oem: { id: string; name: string; code: string };
  customerName: string | null;
  city: string | null;
  dealer: { id: string; name: string; code: string };
  sku: { id: string; code: string; name: string };
  serialNumber: string | null;
  source: 'COMMISSIONING' | 'MANUAL' | null;
  commissionedOn: string | null;
  startDate: string | null;
  endDate: string | null;
  warrantyDays: number | null;
  status: WStatus;
  daysLeft: number | null;
  expiredDaysAgo: number | null;
  used: number | null;
};
type List = { items: Row[]; total: number; page: number; pageSize: number; kpis: Record<WStatus, number>; expiringSoonDays: number; today: string };
type Options = { dealers: { id: string; name: string; code: string; oemId: string }[]; skus: { id: string; code: string; name: string }[] };
type Detail = {
  booking: {
    publicId: string; oemBookingId: string; caseId: string | null; createdAt: string; carModel: string | null;
    customer: { name: string | null; city: string | null; state: string | null; phone: string | null; email: string | null; address: string | null; pincode: string | null; piiHidden?: boolean };
    oem: { name: string; code: string };
    dealer: { name: string; code: string; city: string | null; gstin: string | null };
  };
  sku: { code: string; name: string; chargerType: string; connectors: { standard: string; type: string }[]; currentWarrantyDays: number; inclusions: string[]; exclusions: string[] };
  warranty: { id?: string; source?: 'COMMISSIONING' | 'MANUAL'; serialNumber?: string | null; commissionedOn?: string; startDate?: string; endDate?: string; warrantyDays?: number; status: WStatus; daysLeft: number | null; expiredDaysAgo: number | null; used: number | null };
  commissioning: { reportNumber: string | null; completedAt: string | null } | null;
  manualAllowed: boolean;
  stages: { stage: 'SURVEY' | 'INSTALLATION_KIT'; status: string; paidAt: string | null; amountPaise: number; invoices: { id: string; number: string | null; status: string; hasPdf: boolean; amountPaise: number }[] }[];
  timeline: { at: string; kind: string; text: string; by: string | null }[];
  expiringSoonDays: number;
};

const STATUS: Record<WStatus, { label: string; tone: ChipTone; icon: string }> = {
  ACTIVE: { label: 'Active', tone: 'success', icon: 'verified' },
  EXPIRING_SOON: { label: 'Expiring soon', tone: 'warning', icon: 'schedule' },
  EXPIRED: { label: 'Expired', tone: 'danger', icon: 'event_busy' },
  NOT_STARTED: { label: 'Not started', tone: 'muted', icon: 'hourglass_empty' },
};
const STAGE = { SURVEY: 'Survey', INSTALLATION_KIT: 'Installation Kit' } as const;
const PAGE_SIZE = 50;
const EMPTY = { oemId: '', dealerId: '', skuId: '', status: '', startFrom: '', startTo: '', endFrom: '', endTo: '', expiringWithin: '', q: '' };
type Filters = typeof EMPTY;

function DaysLeft({ r }: { r: Pick<Row, 'status' | 'daysLeft' | 'expiredDaysAgo' | 'used'> }) {
  if (r.status === 'NOT_STARTED') return <span className="text-outline">Commissioning pending</span>;
  const pct = Math.round((r.used ?? 0) * 100);
  const bar = r.status === 'EXPIRED' ? 'bg-bb-status-faulted' : r.status === 'EXPIRING_SOON' ? 'bg-bb-status-preparing' : 'bg-bb-status-available';
  return (
    <div className="flex flex-col gap-1 min-w-[7rem]">
      <span className={cx('font-data-mono text-data-mono', r.status === 'EXPIRED' && 'text-bb-status-faulted')}>
        {r.status === 'EXPIRED' ? `Expired ${r.expiredDaysAgo} day${r.expiredDaysAgo === 1 ? '' : 's'} ago` : `${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`}
      </span>
      <div className="h-1.5 w-full rounded-full bg-surface-container-highest" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% of the warranty used`}>
        <div className={cx('h-1.5 rounded-full', bar)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export const WarrantyChip = ({ status }: { status: WStatus }) => <StatusChip tone={STATUS[status].tone} icon={STATUS[status].icon}>{STATUS[status].label}</StatusChip>;

export function WarrantyTracker({ dealer = false }: { dealer?: boolean }) {
  const { can } = useAuth();
  const { oems } = useOem();
  const base = dealer ? '/dealer/warranties' : '/warranties';
  const [f, setF] = useState<Filters>(EMPTY);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<List | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncing, setSyncing] = useState(false);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    return p;
  }, [f]);
  const datesOk = (!f.startFrom || !f.startTo || f.startFrom <= f.startTo) && (!f.endFrom || !f.endTo || f.endFrom <= f.endTo);

  const load = useCallback(() => {
    if (!datesOk) return;
    const p = new URLSearchParams(qs);
    p.set('page', String(page));
    p.set('pageSize', String(PAGE_SIZE));
    setError(null);
    api<List>(`${base}?${p}`).then(setList).catch((e: Error) => setError(e.message));
  }, [qs, page, base, datesOk]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!dealer) api<Options>('/warranties/meta/options').then(setOptions).catch(() => setOptions({ dealers: [], skus: [] }));
  }, [dealer]);
  // Search applies after a short pause.
  useEffect(() => {
    const t = setTimeout(() => {
      setF((x) => (x.q === q.trim() ? x : { ...x, q: q.trim() }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const set = (k: keyof Filters, v: string) => {
    setF((x) => ({ ...x, [k]: v, ...(k === 'oemId' ? { dealerId: '' } : {}) }));
    setPage(1);
  };
  const syncNow = async () => {
    setSyncing(true);
    setMsg(null);
    try {
      const r = await api<{ checked: number; created: number; replacedManual: number; updated: number; failed: number }>('/warranties/sync', { method: 'POST', body: '{}' });
      setMsg({ ok: !r.failed, text: `Checked ${r.checked} commissioning(s): ${r.created} new, ${r.replacedManual} manual date(s) replaced, ${r.updated} updated${r.failed ? `, ${r.failed} failed` : ''}.` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Sync failed' });
    } finally {
      setSyncing(false);
    }
  };

  const k = list?.kpis;
  const soon = list?.expiringSoonDays ?? 30;
  const tiles: { status: WStatus; label: string; icon: string; tone: 'default' | 'warning' | 'danger' }[] = [
    { status: 'ACTIVE', label: 'ACTIVE', icon: 'verified', tone: 'default' },
    { status: 'EXPIRING_SOON', label: `EXPIRING IN NEXT ${soon} DAYS`, icon: 'schedule', tone: 'warning' },
    { status: 'EXPIRED', label: 'EXPIRED', icon: 'event_busy', tone: 'danger' },
    { status: 'NOT_STARTED', label: 'NOT STARTED', icon: 'hourglass_empty', tone: 'default' },
  ];
  const dealers = (options?.dealers ?? []).filter((d) => !f.oemId || d.oemId === f.oemId);
  const filtered = Object.entries(f).some(([, v]) => v);
  const cols = dealer ? 9 : 11;

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title={dealer ? 'Warranty' : 'Warranty Tracker'}
        subtitle={`The warranty starts on the commissioning date and runs for the charger SKU's warranty days. Expiring soon = ${soon} days or fewer left (IST).`}
        actions={
          <div className="flex flex-wrap gap-space-xs">
            {!dealer && can('warranty.edit') && (
              <Button icon="sync" disabled={syncing} onClick={syncNow}>
                {syncing ? 'Syncing…' : 'Sync now'}
              </Button>
            )}
            {!dealer && can('warranty.export') && (
              <>
                <a href={`/api/v1/warranties/export.csv?${qs}`} aria-disabled={!datesOk}>
                  <Button variant="soft" icon="download" disabled={!datesOk}>CSV</Button>
                </a>
                <a href={`/api/v1/warranties/export.pdf?${qs}`} aria-disabled={!datesOk}>
                  <Button variant="soft" icon="picture_as_pdf" disabled={!datesOk}>PDF</Button>
                </a>
              </>
            )}
          </div>
        }
      />
      {msg && <p className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-space-sm">
        {tiles.map((t) => (
          <button key={t.status} type="button" onClick={() => set('status', f.status === t.status ? '' : t.status)} aria-pressed={f.status === t.status} className={cx('text-left rounded-xl transition-all', f.status === t.status && 'ring-2 ring-secondary')}>
            <KpiTile label={t.label} icon={t.icon} tone={t.tone} value={k ? k[t.status] : '—'} sub={f.status === t.status ? 'Filtered • click to clear' : 'Click to filter'} />
          </button>
        ))}
      </div>

      <Card>
        <div className="p-space-md flex flex-col gap-space-sm">
          <div className="flex flex-wrap items-end gap-space-sm">
            <div className="min-w-[16rem] flex-1">
              <Input id="wSearch" label="Search" icon="search" placeholder="Booking ID, serial, customer, dealer" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!dealer && (
              <>
                <Select id="wOem" label="OEM" value={f.oemId} onChange={(e) => set('oemId', e.target.value)}>
                  <option value="">All OEMs in my scope</option>
                  {oems.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </Select>
                <Select id="wDealer" label="Dealer" value={f.dealerId} onChange={(e) => set('dealerId', e.target.value)}>
                  <option value="">All dealers</option>
                  {dealers.map((d) => (
                    <option key={d.id} value={d.id}>{d.name} ({d.code})</option>
                  ))}
                </Select>
                <Select id="wSku" label="Charger SKU" value={f.skuId} onChange={(e) => set('skuId', e.target.value)}>
                  <option value="">All SKUs</option>
                  {(options?.skus ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.code} – {s.name}</option>
                  ))}
                </Select>
              </>
            )}
            <Select id="wStatus" label="Status" value={f.status} onChange={(e) => set('status', e.target.value)}>
              <option value="">All statuses</option>
              {(Object.keys(STATUS) as WStatus[]).map((s) => (
                <option key={s} value={s}>{STATUS[s].label}</option>
              ))}
            </Select>
          </div>
          <div className="flex flex-wrap items-end gap-space-sm">
            <Input id="wStartFrom" label="Start from" type="date" value={f.startFrom} onChange={(e) => set('startFrom', e.target.value)} />
            <Input id="wStartTo" label="Start to" type="date" value={f.startTo} onChange={(e) => set('startTo', e.target.value)} />
            <Input id="wEndFrom" label="End from" type="date" value={f.endFrom} onChange={(e) => set('endFrom', e.target.value)} />
            <Input id="wEndTo" label="End to" type="date" value={f.endTo} onChange={(e) => set('endTo', e.target.value)} error={datesOk ? undefined : 'From must be on or before To'} />
            <Input id="wWithin" label="Expiring within (days)" type="number" min={1} max={3650} inputMode="numeric" value={f.expiringWithin} onChange={(e) => set('expiringWithin', e.target.value.replace(/\D/g, ''))} />
            {filtered && (
              <Button variant="ghost" icon="filter_alt_off" onClick={() => { setF(EMPTY); setQ(''); setPage(1); }}>
                Clear filters
              </Button>
            )}
          </div>
        </div>
        {error && <p className="px-space-md pb-space-sm font-body-sm text-body-sm text-error">{error}</p>}
        <Table
          head={
            <>
              {!dealer && <Th>OEM</Th>}
              <Th>Booking</Th>
              <Th>Customer</Th>
              {!dealer && <Th>Dealer</Th>}
              <Th>Charger SKU / serial</Th>
              <Th>Commissioned</Th>
              <Th>Warranty start</Th>
              <Th>Warranty end</Th>
              <Th align="right">Days</Th>
              <Th>Days left</Th>
              <Th>Status</Th>
            </>
          }
          empty={list?.items.length === 0 && <EmptyState icon="verified" title={filtered ? 'No warranties match these filters' : 'No bookings yet'}>{filtered ? 'Change or clear the filters.' : 'Bookings appear here; the warranty starts when the charger is commissioned.'}</EmptyState>}
        >
          {!list ? (
            <SkeletonRows cols={cols} rows={6} />
          ) : (
            list.items.map((r) => (
              <tr key={r.bookingId} onClick={() => setOpen(r.publicId)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(r.publicId))} tabIndex={0} className="cursor-pointer hover:bg-surface-container transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary" aria-label={`Open warranty of ${r.oemBookingId}`}>
                {!dealer && <Td className="font-label-ui text-label-ui">{r.oem.name}</Td>}
                <Td className="font-data-mono text-data-mono">
                  <div className="text-secondary">{r.oemBookingId}</div>
                  <div className="text-outline">{r.publicId}</div>
                </Td>
                <Td>
                  <div className="font-label-ui text-label-ui truncate max-w-[12rem]">{r.customerName ?? '—'}</div>
                  <div className="font-body-sm text-body-sm text-on-surface-variant">{r.city ?? '—'}</div>
                </Td>
                {!dealer && (
                  <Td>
                    <div className="font-label-ui text-label-ui truncate max-w-[12rem]">{r.dealer.name}</div>
                    <div className="font-data-mono text-data-mono text-outline">{r.dealer.code}</div>
                  </Td>
                )}
                <Td>
                  <div className="font-label-ui text-label-ui" title={r.sku.name}>{r.sku.code} – {r.sku.name}</div>
                  <div className="font-data-mono text-data-mono text-outline">{r.serialNumber ?? '—'}</div>
                </Td>
                <Td className="font-data-mono text-data-mono">
                  {r.commissionedOn ? formatDate(r.commissionedOn) : '—'}
                  {r.source === 'MANUAL' && <div className="text-outline">manual</div>}
                </Td>
                <Td className="font-data-mono text-data-mono">{r.startDate ? formatDate(r.startDate) : '—'}</Td>
                <Td className="font-data-mono text-data-mono">{r.endDate ? formatDate(r.endDate) : '—'}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{r.warrantyDays ?? '—'}</Td>
                <Td><DaysLeft r={r} /></Td>
                <Td><WarrantyChip status={r.status} /></Td>
              </tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={Math.max(1, Math.ceil(list.total / PAGE_SIZE))} total={list.total} pageSize={PAGE_SIZE} noun="bookings" onPage={setPage} />}
      </Card>
      {open && <WarrantyPanel refId={open} dealer={dealer} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <span className={cx(mono ? 'font-data-mono text-data-mono' : 'font-label-ui text-label-ui', 'text-on-surface break-words')}>{children}</span>
    </div>
  );
}
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-space-xs">
    <h3 className="font-label-caps text-label-caps text-on-surface-variant">{title}</h3>
    {children}
  </section>
);

function WarrantyPanel({ refId, dealer, onClose, onChanged }: { refId: string; dealer: boolean; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const base = dealer ? '/dealer/warranties' : '/warranties';
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState('');
  const [serial, setSerial] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    api<Detail>(`${base}/${encodeURIComponent(refId)}`).then(setD).catch((e: Error) => setError(e.message));
  }, [base, refId]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const next = await api<Detail>(`/warranties/${encodeURIComponent(refId)}/manual`, { method: 'PUT', body: JSON.stringify({ commissionedOn: date, serialNumber: serial.trim() || null }) });
      setD(next);
      setEditing(false);
      onChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  const startEdit = () => {
    setDate(d?.warranty.commissionedOn ?? '');
    setSerial(d?.warranty.serialNumber ?? '');
    setFormError(null);
    setEditing(true);
  };

  const w = d?.warranty;
  const b = d?.booking;
  const invoiceHref = (id: string) => (dealer ? `/api/v1/dealer/invoices/${id}/pdf` : `/api/v1/invoices/${id}/pdf`);
  return (
    <SlideOver
      title={b ? `Warranty • ${b.oemBookingId}` : 'Warranty'}
      badge={w ? STATUS[w.status].label : undefined}
      subtitle={b ? `${b.publicId} • ${b.oem.name} • booked ${formatDate(b.createdAt)}` : undefined}
      onClose={onClose}
      footer={
        b && !dealer ? (
          <Link to={`/bookings/${b.publicId}`}>
            <Button variant="soft" icon="open_in_new">Open booking</Button>
          </Link>
        ) : null
      }
    >
      {!d || !b || !w ? (
        <p className="font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</p>
      ) : (
        <div className="flex flex-col gap-space-md">
          <Section title="WARRANTY">
            <div className="rounded-lg bg-surface-container p-space-sm flex flex-col gap-space-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <WarrantyChip status={w.status} />
                {w.source && <span className="font-data-mono text-data-mono text-outline">Source: {w.source === 'COMMISSIONING' ? 'Commissioning app' : 'Manual entry'}</span>}
              </div>
              {w.status === 'NOT_STARTED' ? (
                <p className="font-body-sm text-body-sm text-on-surface-variant">Not started: the charger has not been commissioned yet.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-space-sm">
                    <Fact label="COMMISSIONED ON" mono>{formatDate(w.commissionedOn)}</Fact>
                    <Fact label="WARRANTY START" mono>{formatDate(w.startDate)}</Fact>
                    <Fact label="WARRANTY END" mono>{formatDate(w.endDate)}</Fact>
                    <Fact label="TOTAL DAYS" mono>{w.warrantyDays}</Fact>
                    <Fact label="SERIAL NUMBER" mono>{w.serialNumber ?? '—'}</Fact>
                    <Fact label="DAYS LEFT"><DaysLeft r={w} /></Fact>
                  </div>
                  {w.warrantyDays !== d.sku.currentWarrantyDays && (
                    <p className="font-body-sm text-body-sm text-on-surface-variant flex items-center gap-1">
                      <Icon name="info" className="text-base" />
                      The SKU now says {d.sku.currentWarrantyDays} days; this warranty keeps the {w.warrantyDays} days it started with.
                    </p>
                  )}
                </>
              )}
              {d.commissioning && (
                <p className="font-data-mono text-data-mono text-outline">
                  Commissioning report {d.commissioning.reportNumber ?? '—'} • completed {formatDateTime(d.commissioning.completedAt)}
                </p>
              )}
              {!dealer && can('warranty.edit') && d.manualAllowed && !editing && (
                <div>
                  <Button size="sm" icon="edit_calendar" onClick={startEdit}>
                    {w.source === 'MANUAL' ? 'Correct manual entry' : 'Enter commissioning date'}
                  </Button>
                </div>
              )}
              {!dealer && !d.manualAllowed && w.source === 'COMMISSIONING' && <p className="font-body-sm text-body-sm text-on-surface-variant">Date and serial come from the commissioning app and cannot be changed here.</p>}
              {editing && (
                <form onSubmit={save} className="flex flex-col gap-space-sm border-t border-outline-variant pt-space-sm" noValidate>
                  {formError && <p role="alert" className="font-body-sm text-body-sm text-error">{formError}</p>}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-sm">
                    <Input id="wManualDate" label="Commissioned on" type="date" required value={date} max={new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} />
                    <Input id="wManualSerial" label="Serial number (optional)" value={serial} maxLength={60} onChange={(e) => setSerial(e.target.value)} />
                  </div>
                  <p className="font-body-sm text-body-sm text-on-surface-variant">Not in the future, not before the booking date. If the commissioning app records this charger later, its date replaces this one.</p>
                  <div className="flex gap-space-xs">
                    <Button type="submit" variant="primary" size="sm" disabled={busy || !date}>{busy ? 'Saving…' : 'Save'}</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
                  </div>
                </form>
              )}
            </div>
          </Section>

          <Section title="CUSTOMER AND SITE">
            <div className="grid grid-cols-2 gap-space-sm">
              <Fact label="NAME">{b.customer.name ?? '—'}</Fact>
              <Fact label="PHONE" mono>{b.customer.phone ?? '—'}</Fact>
              <div className="col-span-2">
                <Fact label="ADDRESS">{[b.customer.address, b.customer.city, [b.customer.state, b.customer.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '—'}</Fact>
              </div>
              <Fact label="CAR MODEL">{b.carModel ?? '—'}</Fact>
              {b.caseId && <Fact label="CASE ID" mono>{b.caseId}</Fact>}
            </div>
          </Section>

          <Section title="DEALER AND OEM">
            <div className="grid grid-cols-2 gap-space-sm">
              <Fact label="DEALER">{b.dealer.name} ({b.dealer.code})</Fact>
              <Fact label="OEM">{b.oem.name}</Fact>
              {b.dealer.city && <Fact label="DEALER CITY">{b.dealer.city}</Fact>}
              {b.dealer.gstin && <Fact label="GSTIN" mono>{b.dealer.gstin}</Fact>}
            </div>
          </Section>

          <Section title="CHARGER">
            <div className="grid grid-cols-2 gap-space-sm">
              <Fact label="SKU" mono>{d.sku.code}</Fact>
              <Fact label="MODEL">{d.sku.name}</Fact>
              <Fact label="TYPE">{d.sku.chargerType}</Fact>
              <Fact label="CONNECTORS">{d.sku.connectors.map((c) => `${c.standard} · ${c.type}`).join(', ') || '—'}</Fact>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-sm">
              {(
                [
                  ['WARRANTY INCLUDES', d.sku.inclusions, 'check_circle', 'text-bb-status-available'],
                  ['WARRANTY EXCLUDES', d.sku.exclusions, 'cancel', 'text-bb-status-faulted'],
                ] as const
              ).map(([title, items, icon, color]) => (
                <div key={title} className="rounded-lg bg-surface-container p-space-sm flex flex-col gap-1">
                  <span className="font-label-caps text-label-caps text-on-surface-variant">{title}</span>
                  {items.length ? (
                    <ul className="flex flex-col gap-1">
                      {items.map((t) => (
                        <li key={t} className="font-body-sm text-body-sm text-on-surface flex gap-1.5">
                          <Icon name={icon} className={cx('text-base shrink-0', color)} />
                          {t}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="font-body-sm text-body-sm text-outline">None listed</span>
                  )}
                </div>
              ))}
            </div>
          </Section>

          <Section title="PAYMENTS">
            {d.stages.map((s) => (
              <div key={s.stage} className="rounded-lg bg-surface-container p-space-sm flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="font-label-ui text-label-ui">{STAGE[s.stage]} • {formatINR(s.amountPaise)}</span>
                  <span className="font-data-mono text-data-mono text-outline">{s.paidAt ? `Paid ${formatDateTime(s.paidAt)}` : s.status.replace(/_/g, ' ').toLowerCase()}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {s.invoices.length === 0 && <span className="font-data-mono text-data-mono text-outline">No tax invoice</span>}
                  {s.invoices.map((i) =>
                    i.hasPdf && can('invoices.download') ? (
                      <a key={i.id} href={invoiceHref(i.id)} className="font-data-mono text-data-mono text-secondary hover:underline flex items-center gap-1">
                        <Icon name="receipt_long" className="text-base" />
                        {i.number ?? 'Invoice'}
                      </a>
                    ) : (
                      <span key={i.id} className="font-data-mono text-data-mono">{i.number ?? i.status.toLowerCase()}</span>
                    ),
                  )}
                </div>
              </div>
            ))}
          </Section>

          <Section title="TIMELINE">
            {d.timeline.length === 0 ? (
              <span className="font-body-sm text-body-sm text-outline">Nothing yet.</span>
            ) : (
              <ol className="flex flex-col gap-space-xs border-l border-outline-variant pl-space-sm">
                {d.timeline.map((t, i) => (
                  <li key={`${t.kind}-${i}`} className="flex flex-col">
                    <span className="font-body-sm text-body-sm text-on-surface">{t.text}</span>
                    <span className="font-data-mono text-data-mono text-outline">
                      {t.kind === 'WARRANTY_STARTED' ? formatDate(t.at) : formatDateTime(t.at)}
                      {t.by ? ` • ${t.by}` : ''}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>
      )}
    </SlideOver>
  );
}

/** Settings → System: the expiring-soon threshold (Admin, settings.system). */
export function WarrantySettings() {
  const [days, setDays] = useState('');
  const [saved, setSaved] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ expiringSoonDays: number }>('/warranties/settings')
      .then((r) => {
        setSaved(r.expiringSoonDays);
        setDays(String(r.expiringSoonDays));
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= 1 && n <= 365;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ expiringSoonDays: number }>('/warranties/settings', { method: 'PUT', body: JSON.stringify({ expiringSoonDays: n }) });
      setSaved(r.expiringSoonDays);
      setMsg({ ok: true, text: 'Saved. The Warranty Tracker uses it from now on.' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-space-lg flex flex-col gap-space-md">
      <h2 className="font-headline-sm text-headline-sm text-on-surface">Warranty</h2>
      <form onSubmit={save} className="flex flex-wrap items-end gap-space-sm" noValidate>
        <Input id="wSoonDays" label="Expiring soon: days left or fewer" type="number" min={1} max={365} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} error={days && !valid ? 'Use 1 to 365 days' : undefined} />
        <Button type="submit" variant="primary" disabled={busy || !valid || n === saved}>{busy ? 'Saving…' : 'Save'}</Button>
      </form>
      <p className="font-body-sm text-body-sm text-on-surface-variant">A warranty with this many days left or fewer shows as Expiring soon (default 30). Days are counted in IST, today included.</p>
      {msg && <p className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
    </Card>
  );
}
