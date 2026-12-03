import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { SlideOver } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Pagination, PageHeader, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api } from '../lib/api';
import { formatCount, formatDate, formatDateTime, formatINR } from '../lib/format';

type Row = {
  dealerId: string;
  dealerName: string;
  dealerCode: string;
  city: string | null;
  active: boolean;
  openRequests: number;
  surveyPendingPaise: number;
  kitPendingPaise: number;
  totalPendingPaise: number;
  oldestPendingDays: number | null;
  age0to7Paise: number;
  age8to15Paise: number;
  age16to30Paise: number;
  age30plusPaise: number;
  kitUnlockedNotRequested: number;
  followUps: number;
  lastFollowUpAt: string | null;
  lastFollowUpType: string | null;
  lastPaymentAt: string | null;
  lastPaymentPaise: number | null;
  collectedThisMonthPaise: number;
};
type Totals = Omit<Row, 'dealerId' | 'dealerName' | 'dealerCode' | 'city' | 'active' | 'oldestPendingDays' | 'lastFollowUpAt' | 'lastFollowUpType' | 'lastPaymentAt' | 'lastPaymentPaise'>;
type DuesList = { page: number; total: number; totalPages: number; totals: Totals; items: Row[] };

const FU_TYPES = [
  ['CALL', 'Call', 'call'],
  ['WHATSAPP', 'WhatsApp', 'chat'],
  ['EMAIL', 'Email', 'mail'],
  ['VISIT', 'Visit', 'storefront'],
] as const;
const FU_ICON: Record<string, string> = { CALL: 'call', WHATSAPP: 'chat', EMAIL: 'mail', VISIT: 'storefront', RESEND: 'forward_to_inbox' };
const ageTone = (d: number | null) => (d == null ? 'muted' : d > 30 ? 'danger' : d > 15 ? 'danger' : d > 7 ? 'warning' : 'info');

/** Side panel to log a call / WhatsApp / email / visit, with an optional next follow-up date. */
export function LogFollowUpPanel({ dealer, bookingId, paymentRequestId, onClose, onSaved }: { dealer: { id: string; name: string }; bookingId?: string | null; paymentRequestId?: string | null; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<(typeof FU_TYPES)[number][0]>('CALL');
  const [note, setNote] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <SlideOver
      title="Log follow-up"
      badge={dealer.name}
      subtitle={bookingId ? `Booking ${bookingId}` : 'Dealer-level follow-up'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="save"
            disabled={busy || note.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await api('/follow-ups', { method: 'POST', body: JSON.stringify({ dealerId: dealer.id, bookingId: bookingId ?? null, paymentRequestId: paymentRequestId ?? null, type, note: note.trim(), nextFollowUpDate: next || null }) });
                onSaved();
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Failed');
              } finally {
                setBusy(false);
              }
            }}
          >
            Save follow-up
          </Button>
        </>
      }
    >
      <div>
        <span className="font-label-caps text-label-caps text-on-surface-variant">TYPE</span>
        <div className="grid grid-cols-4 gap-space-sm mt-space-xs">
          {FU_TYPES.map(([k, label, icon]) => (
            <button key={k} type="button" aria-pressed={type === k} onClick={() => setType(k)} className={cx('rounded-lg p-space-sm flex flex-col items-center gap-1 font-label-ui text-label-ui', type === k ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-on-surface-variant hover:text-on-surface')}>
              <Icon name={icon} className="text-lg" />
              {label}
            </button>
          ))}
        </div>
        <p className="font-data-mono text-data-mono text-outline mt-1">Resends are logged automatically.</p>
      </div>
      <label className="flex flex-col gap-1">
        <span className="font-label-caps text-label-caps text-on-surface-variant">NOTE (REQUIRED)</span>
        <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Spoke to accounts; payment promised by Friday" className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none resize-none focus:shadow-focus-ring" />
      </label>
      <label className="flex flex-col gap-1 max-w-xs">
        <span className="font-label-caps text-label-caps text-on-surface-variant">NEXT FOLLOW-UP (OPTIONAL)</span>
        <input type="date" value={next} onChange={(e) => setNext(e.target.value)} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none [color-scheme:dark] focus:shadow-focus-ring" />
      </label>
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
    </SlideOver>
  );
}

export function DealerDues() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [data, setData] = useState<DuesList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const qs = params.toString();
  const page = Number(params.get('page') ?? '1') || 1;

  useEffect(() => {
    api<DuesList>(`/dealer-dues${qs ? `?${qs}` : ''}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [qs]);

  useEffect(() => {
    const t = setTimeout(() => (params.get('q') ?? '') !== search.trim() && set('q', search.trim()), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function set(k: string, v: string) {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    setParams(next);
  }
  const exportQs = new URLSearchParams({ ...(params.get('stage') ? { stage: params.get('stage')! } : {}) }).toString();
  const t = data?.totals;

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Dealer Dues"
        subtitle="What each dealer still has to pay: sent payment requests that are not paid or cancelled. Age counts from when the request was created."
        actions={
          <>
            <a href={`/api/v1/reports/dues/export.csv${exportQs ? `?${exportQs}` : ''}`}>
              <Button icon="table_view">Export CSV</Button>
            </a>
            <a href={`/api/v1/reports/dues/export.pdf${exportQs ? `?${exportQs}` : ''}`}>
              <Button variant="primary" icon="picture_as_pdf">
                Export PDF
              </Button>
            </a>
          </>
        }
      />

      {t && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-space-sm">
          {(
            [
              ['TOTAL PENDING', <Money v={t.totalPendingPaise} />, `${formatCount(t.openRequests)} open requests`, 'border-bb-status-faulted', 'text-bb-status-faulted'],
              ['SURVEY PENDING', <Money v={t.surveyPendingPaise} />, 'Stage 1', 'border-bb-status-preparing', 'text-on-surface'],
              ['KIT PENDING', <Money v={t.kitPendingPaise} />, 'Stage 2', 'border-bb-blue-bright', 'text-on-surface'],
              ['KIT UNLOCKED, NOT REQUESTED', <Num v={t.kitUnlockedNotRequested} />, 'bookings', 'border-secondary-container', 'text-secondary'],
              ['COLLECTED THIS MONTH', <Money v={t.collectedThisMonthPaise} />, 'all dealers shown', 'border-bb-status-available', 'text-bb-status-available'],
            ] as const
          ).map(([l, v, sub, b, tone]) => (
            <div key={l} className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${b}`}>
              <span className="font-label-caps text-label-caps text-on-surface-variant">{l}</span>
              <div className={`font-headline-md text-headline-md font-bold ${tone}`}>{v}</div>
              <span className="font-data-mono text-data-mono text-on-surface-variant">{sub}</span>
            </div>
          ))}
        </div>
      )}

      <Card className="p-space-md grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-space-sm items-center">
        <div className="relative xl:col-span-2">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
          <input aria-label="Search dealer" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Dealer name, code or city" className="w-full bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-4 py-2.5 rounded-lg outline-none placeholder:text-outline focus:shadow-focus-ring" />
        </div>
        <Select aria-label="Ageing" icon="schedule" value={params.get('ageing') ?? ''} onChange={(e) => set('ageing', e.target.value)}>
          <option value="">All ages</option>
          <option value="0-7">0–7 days</option>
          <option value="8-15">8–15 days</option>
          <option value="16-30">16–30 days</option>
          <option value="30+">30+ days</option>
        </Select>
        <Select aria-label="Stage" icon="flag" value={params.get('stage') ?? ''} onChange={(e) => set('stage', e.target.value)}>
          <option value="">Both stages</option>
          <option value="SURVEY">Survey</option>
          <option value="INSTALLATION_KIT">Installation Kit</option>
        </Select>
        <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
          <input type="checkbox" checked={params.get('hasPending') === 'true'} onChange={(e) => set('hasPending', e.target.checked ? 'true' : '')} />
          Has pending only
        </label>
      </Card>

      <Card>
        {error ? (
          <EmptyState icon="error" title="Could not load dealer dues">
            {error}
          </EmptyState>
        ) : (
          <Table
            head={
              <>
                <Th>Dealer</Th>
                <Th align="right">Open</Th>
                <Th align="right">Survey ₹</Th>
                <Th align="right">Kit ₹</Th>
                <Th align="right">Total ₹</Th>
                <Th>Oldest</Th>
                <Th align="right">0–7</Th>
                <Th align="right">8–15</Th>
                <Th align="right">16–30</Th>
                <Th align="right">30+</Th>
                <Th>Follow-ups</Th>
                <Th>Last payment</Th>
                <Th align="right">This month ₹</Th>
              </>
            }
            empty={data?.items.length === 0 && <EmptyState icon="task_alt" title="No dealers match these filters" />}
          >
            {!data ? (
              <SkeletonRows cols={13} />
            ) : (
              <>
                {data.items.map((r) => (
                  <tr key={r.dealerId} onClick={() => navigate(`/dealer-dues/${r.dealerId}`)} className="cursor-pointer hover:!bg-surface-container-high/60 transition-colors" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && navigate(`/dealer-dues/${r.dealerId}`)}>
                    <Td>
                      <div className="flex flex-col">
                        <span className="font-label-ui text-label-ui text-on-surface">{r.dealerName}</span>
                        <span className="font-label-caps text-label-caps text-bb-mint">
                          {r.dealerCode}
                          {r.city ? ` • ${r.city}` : ''}
                        </span>
                        {r.kitUnlockedNotRequested > 0 && <span className="font-data-mono text-data-mono text-secondary">{r.kitUnlockedNotRequested} kit unlocked, not requested</span>}
                      </div>
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono">
                      {r.openRequests}
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono whitespace-nowrap">
                      {formatINR(r.surveyPendingPaise)}
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono whitespace-nowrap">
                      {formatINR(r.kitPendingPaise)}
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono font-semibold text-on-surface whitespace-nowrap">
                      {formatINR(r.totalPendingPaise)}
                    </Td>
                    <Td>{r.oldestPendingDays == null ? <span className="text-outline">—</span> : <StatusChip tone={ageTone(r.oldestPendingDays)}>{r.oldestPendingDays} days</StatusChip>}</Td>
                    {[r.age0to7Paise, r.age8to15Paise, r.age16to30Paise, r.age30plusPaise].map((v, i) => (
                      <Td key={i} align="right" className={cx('font-data-mono text-data-mono whitespace-nowrap', v ? (i >= 2 ? 'text-bb-status-faulted' : i === 1 ? 'text-bb-status-preparing' : 'text-on-surface') : 'text-outline')}>
                        {v ? formatINR(v) : '—'}
                      </Td>
                    ))}
                    <Td>
                      <div className="flex flex-col">
                        <span className="font-data-mono text-data-mono text-on-surface">{r.followUps}</span>
                        {r.lastFollowUpAt && (
                          <span className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">
                            {formatDate(r.lastFollowUpAt)} • {r.lastFollowUpType}
                          </span>
                        )}
                      </div>
                    </Td>
                    <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{r.lastPaymentAt ? `${formatDate(r.lastPaymentAt)} • ${formatINR(r.lastPaymentPaise ?? 0)}` : '—'}</Td>
                    <Td align="right" className="font-data-mono text-data-mono text-bb-status-available whitespace-nowrap">
                      {formatINR(r.collectedThisMonthPaise)}
                    </Td>
                  </tr>
                ))}
                {t && data.items.length > 0 && (
                  <tr className="!bg-surface-container-lowest font-label-ui text-label-ui">
                    <td className="px-space-md py-3 text-on-surface">TOTAL ({data.total} dealers)</td>
                    <td className="px-space-md py-3 text-right text-secondary">{t.openRequests}</td>
                    {[t.surveyPendingPaise, t.kitPendingPaise, t.totalPendingPaise].map((v, i) => (
                      <td key={i} className="px-space-md py-3 text-right text-secondary whitespace-nowrap">
                        {formatINR(v)}
                      </td>
                    ))}
                    <td />
                    {[t.age0to7Paise, t.age8to15Paise, t.age16to30Paise, t.age30plusPaise].map((v, i) => (
                      <td key={i} className="px-space-md py-3 text-right text-secondary whitespace-nowrap">
                        {formatINR(v)}
                      </td>
                    ))}
                    <td className="px-space-md py-3 text-secondary">{t.followUps}</td>
                    <td />
                    <td className="px-space-md py-3 text-right text-secondary whitespace-nowrap">{formatINR(t.collectedThisMonthPaise)}</td>
                  </tr>
                )}
              </>
            )}
          </Table>
        )}
        {data && data.total > 0 && (
          <Pagination
            page={page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={20}
            noun="dealers"
            onPage={(p) => {
              const next = new URLSearchParams(params);
              if (p > 1) next.set('page', String(p));
              else next.delete('page');
              setParams(next);
            }}
          />
        )}
      </Card>
    </div>
  );
}

type Detail = {
  dealer: { id: string; name: string; dealerCode: string; gstin: string | null; emails: string[]; phone: string | null; city: string | null; state: string | null; active: boolean };
  summary: Row | null;
  pending: { requestId: string; bookingId: string; publicId: string; customerName: string | null; stage: 'SURVEY' | 'INSTALLATION_KIT'; chargerSku: { skuCode: string; modelName: string }; amountPaise: number; createdAt: string; lastSentAt: string | null; sendCount: number; quoteNumber: string | null; ageDays: number }[];
  followUps: { id: string; type: string; note: string | null; bookingId: string | null; nextFollowUpDate: string | null; createdAt: string; createdBy: string }[];
  payments: { id: string; razorpayPaymentId: string; bookingId: string; publicId: string; stage: string; amountPaise: number; capturedAt: string | null; invoiceNumber: string | null }[];
};

export function DealerDuesDetail() {
  const { id = '' } = useParams();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [log, setLog] = useState<{ bookingId?: string; requestId?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    api<Detail>(`/dealers/${id}/dues`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error) return <div className="p-space-lg"><EmptyState icon="error" title="Could not load this dealer">{error}</EmptyState></div>;
  if (!data) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">Loading…</div>;
  const s = data.summary;
  const d = data.dealer;

  const resend = async (requestId: string) => {
    setBusy(requestId);
    setMsg(null);
    try {
      await api(`/payment-requests/${requestId}/resend`, { method: 'POST' });
      setMsg('Request re-sent in the same email thread. A RESEND follow-up was logged.');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Resend failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        eyebrow={
          <>
            <Link to="/dealer-dues" className="hover:text-primary">
              DEALER DUES
            </Link>
            <Icon name="chevron_right" className="text-xs" />
            <span className="text-secondary">{d.dealerCode}</span>
          </>
        }
        title={d.name}
        subtitle={[d.gstin ? `GSTIN ${d.gstin}` : null, d.emails.join(', '), d.phone, [d.city, d.state].filter(Boolean).join(', ')].filter(Boolean).join(' • ')}
        actions={
          <Button variant="primary" icon="add_comment" onClick={() => setLog({})}>
            Log follow-up
          </Button>
        }
      />
      {msg && <div role="status" className="rounded-lg bg-bb-status-available/15 text-bb-status-available px-space-md py-2 font-body-sm text-body-sm">{msg}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-space-sm">
        {(
          [
            ['SURVEY PENDING', <Money v={s?.surveyPendingPaise ?? 0} />, 'border-bb-status-preparing'],
            ['KIT PENDING', <Money v={s?.kitPendingPaise ?? 0} />, 'border-bb-blue-bright'],
            ['COLLECTED THIS MONTH', <Money v={s?.collectedThisMonthPaise ?? 0} />, 'border-bb-status-available'],
            ['LAST PAYMENT', s?.lastPaymentAt ? `${formatINR(s.lastPaymentPaise ?? 0)} • ${formatDate(s.lastPaymentAt)}` : '—', 'border-secondary-container'],
          ] as const
        ).map(([l, v, b]) => (
          <div key={l} className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${b}`}>
            <span className="font-label-caps text-label-caps text-on-surface-variant">{l}</span>
            <div className="font-headline-sm text-headline-sm font-bold text-on-surface">{v}</div>
          </div>
        ))}
      </div>

      <Card>
        <CardHeader title="Pending requests" badge={<StatusChip tone="danger">{data.pending.length} OPEN</StatusChip>} subtitle={s?.kitUnlockedNotRequested ? `${s.kitUnlockedNotRequested} KIT UNLOCKED, NOT YET REQUESTED` : undefined} />
        <Table
          head={
            <>
              <Th>Booking</Th>
              <Th>Stage</Th>
              <Th align="right">Amount</Th>
              <Th>Age</Th>
              <Th>Last sent</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={data.pending.length === 0 && <EmptyState icon="task_alt" title="Nothing pending for this dealer" />}
        >
          {data.pending.map((p) => (
            <Tr key={p.requestId}>
              <Td>
                <Link to={`/bookings/${encodeURIComponent(p.publicId)}`} className="font-data-mono text-data-mono text-bb-blue-bright hover:underline">
                  {p.bookingId}
                </Link>
                <div className="font-body-sm text-body-sm text-on-surface-variant">{p.customerName ?? '—'}</div>
                <div className="font-data-mono text-data-mono text-outline" title={p.chargerSku.modelName}>
                  {p.chargerSku.skuCode}
                </div>
              </Td>
              <Td>
                <span className="font-label-ui text-label-ui">{p.stage === 'SURVEY' ? 'Survey' : 'Installation Kit'}</span>
              </Td>
              <Td align="right" className="font-data-mono text-data-mono font-semibold">
                {formatINR(p.amountPaise)}
              </Td>
              <Td>
                <StatusChip tone={ageTone(p.ageDays)}>{p.ageDays} days</StatusChip>
              </Td>
              <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">
                {formatDateTime(p.lastSentAt)} ({p.sendCount}×){p.quoteNumber && <span className="block text-outline">Quote {p.quoteNumber}</span>}
              </Td>
              <Td align="right">
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" icon="add_comment" onClick={() => setLog({ bookingId: p.publicId, requestId: p.requestId })}>
                    Log follow-up
                  </Button>
                  <Button size="sm" variant="soft" icon="forward_to_inbox" disabled={busy === p.requestId} onClick={() => resend(p.requestId)}>
                    Resend
                  </Button>
                </div>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg">
        <Card className="p-space-lg flex flex-col gap-space-md">
          <h3 className="font-headline-sm text-headline-sm text-on-surface">Follow-up history</h3>
          {data.followUps.length === 0 ? (
            <p className="font-body-sm text-body-sm text-on-surface-variant">No follow-ups yet.</p>
          ) : (
            <ol className="relative pl-6 flex flex-col gap-space-md before:content-[''] before:absolute before:left-2.5 before:top-3 before:bottom-3 before:w-0.5 before:bg-surface-container-high">
              {data.followUps.map((f) => (
                <li key={f.id} className="relative pl-4">
                  <span className="absolute -left-6 top-0.5 w-5 h-5 rounded-full bg-surface-container-high grid place-items-center">
                    <Icon name={FU_ICON[f.type] ?? 'event'} className="text-xs text-secondary" />
                  </span>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-label-ui text-label-ui text-on-surface">
                      {f.type}
                      {f.bookingId ? ` • ${f.bookingId}` : ''}
                    </span>
                    <span className="font-data-mono text-data-mono text-on-surface-variant">{formatDateTime(f.createdAt)} • {f.createdBy}</span>
                  </div>
                  {f.note && <p className="font-body-sm text-body-sm text-on-surface-variant">{f.note}</p>}
                  {f.nextFollowUpDate && <span className="font-data-mono text-data-mono text-bb-status-preparing">Next follow-up: {formatDate(f.nextFollowUpDate)}</span>}
                </li>
              ))}
            </ol>
          )}
        </Card>
        <Card>
          <CardHeader title="Recent payments" accent="cyan" />
          <Table
            head={
              <>
                <Th>Date</Th>
                <Th>Booking</Th>
                <Th>Invoice</Th>
                <Th align="right">Amount</Th>
              </>
            }
            empty={data.payments.length === 0 && <EmptyState icon="payments" title="No payments yet" />}
          >
            {data.payments.map((p) => (
              <Tr key={p.id}>
                <Td className="font-data-mono text-data-mono whitespace-nowrap">{formatDate(p.capturedAt)}</Td>
                <Td className="font-data-mono text-data-mono">
                  {p.bookingId} • {p.stage === 'SURVEY' ? 'Survey' : 'Kit'}
                </Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{p.invoiceNumber ?? '—'}</Td>
                <Td align="right" className="font-data-mono text-data-mono font-semibold text-bb-status-available">
                  {formatINR(p.amountPaise)}
                </Td>
              </Tr>
            ))}
          </Table>
        </Card>
      </div>

      {log && (
        <LogFollowUpPanel
          dealer={{ id: d.id, name: d.name }}
          bookingId={log.bookingId}
          paymentRequestId={log.requestId}
          onClose={() => setLog(null)}
          onSaved={() => {
            setLog(null);
            setMsg('Follow-up saved. It is in the audit log.');
            void load();
          }}
        />
      )}
    </div>
  );
}
