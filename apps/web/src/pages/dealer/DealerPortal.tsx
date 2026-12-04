import { SettlementChip } from '../../components/payments';
import { CommissionedWarranty, type BookingWarranty } from '../../components/warranty';
import type { SettlementStatus } from '../../lib/api';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Dialog } from '../../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Input, KpiTile, PageHeader, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import { formatDate, formatDateTime, formatINR } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { useOem } from '../../lib/oem';

/*
 * Dealer portal (Step 5i): what a dealer user sees. Everything comes from /api/v1/dealer/*, which runs in
 * the dealer's scope (only this dealer's bookings, payments, invoices and refunds). Read-only, except
 * paying open requests (one by one or many at once in a bulk payment).
 */

type Stage = 'SURVEY' | 'INSTALLATION_KIT';
const STAGE: Record<Stage, string> = { SURVEY: 'Survey', INSTALLATION_KIT: 'Installation Kit' };
const STATUS_LABEL: Record<string, { text: string; tone: 'success' | 'warning' | 'info' | 'muted' | 'primary' | 'danger' }> = {
  PAUSE: { text: 'Survey unpaid', tone: 'warning' },
  INITIATE_SURVEY: { text: 'Survey paid', tone: 'success' },
  LOCKED: { text: 'Locked', tone: 'muted' },
  KIT_PAYMENT_PENDING: { text: 'Kit unpaid', tone: 'warning' },
  INITIATE_INSTALLATION: { text: 'Kit paid', tone: 'success' },
};
const errText = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);
function Banner({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>;
}
const StageChip = ({ status }: { status: string }) => {
  const s = STATUS_LABEL[status] ?? { text: status, tone: 'muted' as const };
  return <StatusChip tone={s.tone}>{s.text}</StatusChip>;
};
const Money = ({ paise, className }: { paise: number; className?: string }) => <span className={cx('font-data-mono text-data-mono', className)}>{formatINR(paise)}</span>;

/* ---------------------------------------------------------------- Dashboard */

type Bucket = { count: number; amountPaise: number };
type DealerDashboardData = {
  outstanding: Bucket;
  byStage: Record<Stage, Bucket>;
  ageing: { d0_7: Bucket; d8_15: Bucket; d16_30: Bucket; d30plus: Bucket };
  paidToday: Bucket;
  paidThisMonth: Bucket;
  lastPayment: { id: string; amountPaise: number; capturedAt: string | null; method: string | null; requests: number; batch: { publicId: string; itemCount: number } | null } | null;
  paymentsInProgress: number;
};

export function DealerDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [d, setD] = useState<DealerDashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<DealerDashboardData>('/dealer/dashboard').then(setD).catch((e: Error) => setError(e.message));
  }, []);
  if (!d) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</div>;
  const ageing: [string, Bucket][] = [
    ['0–7 days', d.ageing.d0_7],
    ['8–15 days', d.ageing.d8_15],
    ['16–30 days', d.ageing.d16_30],
    ['30+ days', d.ageing.d30plus],
  ];
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Dashboard"
        subtitle={`Welcome, ${user?.name ?? ''}. Your outstanding payments and what you paid recently.`}
        actions={
          <Button variant="primary" icon="payments" disabled={d.outstanding.count === 0} onClick={() => navigate('/dealer/pending')}>
            Pay outstanding
          </Button>
        }
      />
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-space-md">
        <KpiTile label="OUTSTANDING" icon="account_balance_wallet" tone="warning" value={formatINR(d.outstanding.amountPaise)} sub={`${d.outstanding.count} payment(s) to make`} />
        <KpiTile label="SURVEY / KIT" icon="splitscreen" value={`${formatINR(d.byStage.SURVEY.amountPaise)} / ${formatINR(d.byStage.INSTALLATION_KIT.amountPaise)}`} sub={`${d.byStage.SURVEY.count} survey • ${d.byStage.INSTALLATION_KIT.count} kit`} />
        <KpiTile label="PAID TODAY" icon="today" tone="success" value={formatINR(d.paidToday.amountPaise)} sub={`${d.paidToday.count} request(s)`} />
        <KpiTile label="PAID THIS MONTH" icon="calendar_month" tone="success" value={formatINR(d.paidThisMonth.amountPaise)} sub={`${d.paidThisMonth.count} request(s)`} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg">
        <Card>
          <CardHeader title="Outstanding by age" subtitle="DAYS SINCE THE PAYMENT REQUEST WAS SENT" accent="cyan" />
          <Table head={<><Th>Age</Th><Th align="right">Requests</Th><Th align="right">Amount</Th></>}>
            {ageing.map(([label, b]) => (
              <Tr key={label}>
                <Td>{label}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{b.count}</Td>
                <Td align="right"><Money paise={b.amountPaise} /></Td>
              </Tr>
            ))}
          </Table>
        </Card>
        <Card className="p-space-lg flex flex-col gap-space-sm">
          <span className="font-label-caps text-label-caps text-on-surface-variant">LAST PAYMENT</span>
          {d.lastPayment ? (
            <>
              <span className="font-headline-md text-headline-md text-on-surface">{formatINR(d.lastPayment.amountPaise)}</span>
              <span className="font-body-sm text-body-sm text-on-surface-variant">
                {formatDateTime(d.lastPayment.capturedAt)} • {d.lastPayment.method ?? 'online'} • {d.lastPayment.requests} request(s)
                {d.lastPayment.batch ? ` • bulk payment ${d.lastPayment.batch.publicId}` : ''}
              </span>
            </>
          ) : (
            <span className="font-body-sm text-body-sm text-outline">No payments yet.</span>
          )}
          {d.paymentsInProgress > 0 && (
            <p className="font-body-sm text-body-sm text-bb-status-preparing flex items-center gap-1">
              <Icon name="hourglass_top" className="text-base" /> {d.paymentsInProgress} payment(s) in progress.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Bookings */

type DealerBookingRow = { id: string; publicId: string; oemBookingId: string; customerName: string | null; chargerSku: { skuCode: string; modelName: string }; createdAt: string; stages: { stage: Stage; status: string; amountPaise: number; paidAt: string | null }[] };

export function DealerBookings() {
  const [list, setList] = useState<{ items: DealerBookingRow[]; total: number; totalPages: number } | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ items: DealerBookingRow[]; total: number; totalPages: number }>(`/dealer/bookings?${new URLSearchParams({ page: String(page), ...(q.trim() ? { q: q.trim() } : {}) })}`)
        .then(setList)
        .catch(() => setList({ items: [], total: 0, totalPages: 1 }));
    }, 250);
    return () => clearTimeout(t);
  }, [q, page]);
  const stage = (b: DealerBookingRow, s: Stage) => b.stages.find((x) => x.stage === s);
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Bookings" subtitle="Your bookings and their Survey and Installation Kit payments (view only)." />
      <Card>
        <CardHeader
          title="Bookings"
          accent="cyan"
          aside={<input aria-label="Search bookings" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Booking ID or customer" className="bg-surface-container text-on-surface font-body-sm text-body-sm px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />}
        />
        <Table head={<><Th>Booking</Th><Th>Customer</Th><Th>Charger SKU</Th><Th>Survey</Th><Th>Installation Kit</Th><Th>Created</Th></>} empty={list?.items.length === 0 && <EmptyState icon="electric_bolt" title="No bookings" />}>
          {!list ? (
            <SkeletonRows cols={6} rows={4} />
          ) : (
            list.items.map((b) => (
              <Tr key={b.id}>
                <Td>
                  <Link to={`/dealer/bookings/${b.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{b.oemBookingId}</Link>
                </Td>
                <Td>{b.customerName ?? <span className="text-outline">—</span>}</Td>
                <Td className="font-data-mono text-data-mono">{b.chargerSku.skuCode}</Td>
                <Td>{stage(b, 'SURVEY') && <StageChip status={stage(b, 'SURVEY')!.status} />}</Td>
                <Td>{stage(b, 'INSTALLATION_KIT') && <StageChip status={stage(b, 'INSTALLATION_KIT')!.status} />}</Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{formatDate(b.createdAt)}</Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="bookings" onPage={setPage} />}
      </Card>
    </div>
  );
}

type DealerBookingDetailData = {
  booking: { publicId: string; oemBookingId: string; customerName: string | null; phone: string | null; email: string | null; address: string | null; city: string | null; carModel: string | null; chargerSku: { skuCode: string; modelName: string; chargerType: string }; createdAt: string };
  stages: { stage: Stage; status: string; amountPaise: number; paidAt: string | null; openRequest: { id: string; amountPaise: number } | null; payments: { paymentId: string; amountPaise: number; refundedPaise: number; capturedAt: string | null; method: string | null; batch: { publicId: string } | null; invoice: { id: string; invoiceNumber: string; hasPdf: boolean } | null }[] }[];
  timeline: { at: string; kind: string; text: string }[];
  warranty: BookingWarranty | null;
};

export function DealerBookingDetail() {
  const { ref = '' } = useParams();
  const navigate = useNavigate();
  const [d, setD] = useState<DealerBookingDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<DealerBookingDetailData>(`/dealer/bookings/${encodeURIComponent(ref)}`).then(setD).catch((e: Error) => setError(e.message));
  }, [ref]);
  if (!d) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading booking…'}</div>;
  const b = d.booking;
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <div className="flex items-center gap-space-xs text-on-surface-variant">
        <Link to="/dealer/bookings" className="font-label-ui text-label-ui hover:text-primary">Bookings</Link>
        <Icon name="chevron_right" className="text-sm" />
        <span className="font-data-mono text-data-mono text-secondary px-space-xs py-0.5 rounded bg-surface-container-high">{b.oemBookingId}</span>
      </div>
      <Card className="p-space-lg grid grid-cols-1 md:grid-cols-3 gap-space-md">
        <div><span className="font-label-caps text-label-caps text-on-surface-variant block">CUSTOMER</span>{b.customerName ?? '—'}<div className="font-data-mono text-data-mono text-on-surface-variant">{[b.phone, b.email].filter(Boolean).join(' • ')}</div></div>
        <div><span className="font-label-caps text-label-caps text-on-surface-variant block">SITE</span>{[b.address, b.city].filter(Boolean).join(', ') || '—'}<div className="font-data-mono text-data-mono text-on-surface-variant">{b.carModel ?? ''}</div></div>
        <div><span className="font-label-caps text-label-caps text-on-surface-variant block">CHARGER</span>{b.chargerSku.modelName} ({b.chargerSku.skuCode})<div className="font-data-mono text-data-mono text-on-surface-variant">{b.chargerSku.chargerType} • booked {formatDate(b.createdAt)}</div></div>
      </Card>
      {d.warranty && <CommissionedWarranty w={d.warranty} trackerLink={`/dealer/warranty?q=${encodeURIComponent(b.oemBookingId)}`} />}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg">
        {d.stages.map((s) => (
          <Card key={s.stage} className="p-space-lg flex flex-col gap-space-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-headline-sm text-headline-sm text-on-surface">{STAGE[s.stage]}</h2>
              <StageChip status={s.status} />
            </div>
            <span className="font-body-sm text-body-sm text-on-surface-variant">Amount {formatINR(s.amountPaise)}{s.paidAt ? ` • paid ${formatDate(s.paidAt)}` : ''}</span>
            {s.openRequest && (
              <Button variant="primary" icon="payments" onClick={() => navigate(`/dealer/pending?select=${s.openRequest!.id}`)}>
                Pay {formatINR(s.openRequest.amountPaise)}
              </Button>
            )}
            {s.payments.map((p) => (
              <div key={p.paymentId} className="rounded-lg bg-surface-container px-space-md py-2 font-body-sm text-body-sm flex flex-wrap justify-between gap-2">
                <span>
                  {formatINR(p.amountPaise)} • {formatDateTime(p.capturedAt)} {p.batch && <StatusChip tone="info">Bulk {p.batch.publicId}</StatusChip>}
                  {p.refundedPaise > 0 && <span className="text-error"> • refunded {formatINR(p.refundedPaise)}</span>}
                </span>
                {p.invoice && (p.invoice.hasPdf ? <a className="text-secondary hover:underline" href={`/api/v1/dealer/invoices/${p.invoice.id}/pdf`}>{p.invoice.invoiceNumber}</a> : <span className="text-outline">{p.invoice.invoiceNumber} (PDF soon)</span>)}
              </div>
            ))}
          </Card>
        ))}
      </div>
      <Card className="p-space-lg">
        <span className="font-label-caps text-label-caps text-on-surface-variant">TIMELINE</span>
        <ul className="mt-space-sm flex flex-col gap-1">
          {d.timeline.map((e, i) => (
            <li key={i} className="font-body-sm text-body-sm text-on-surface flex gap-space-sm">
              <span className="font-data-mono text-data-mono text-on-surface-variant w-40 shrink-0">{formatDateTime(e.at)}</span>
              {e.text}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Pending payments + bulk payment */

type PendingRow = {
  requestId: string;
  booking: { id: string; publicId: string; oemBookingId: string; customerName: string | null };
  stage: Stage;
  amountPaise: number;
  taxablePaise: number | null;
  gstPaise: number | null;
  gstRate: number | null;
  sentAt: string;
  ageDays: number;
  inProgress: { id: string; publicId: string; expiresAt: string } | null;
  /** Zoho quote of the request (Step 6b). */
  quote: { number: string | null; hasPdf: boolean } | null;
};
type Checkout = { mode: 'mock' | 'test' | 'live'; keyId: string | null; orderId: string; amountPaise: number; currency: string; name: string; description: string; prefill: { name: string; email: string }; notes: Record<string, string> };
type BatchStatus = { id: string; publicId: string; status: string; totalPaise: number; itemCount: number; excessPaise: number };
type RazorpayCtor = new (o: Record<string, unknown>) => { open(): void; on(ev: string, fn: (r: unknown) => void): void };

/** Razorpay Standard Checkout script, loaded once on demand. */
function loadCheckout(): Promise<RazorpayCtor> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => (w.Razorpay ? resolve(w.Razorpay) : reject(new Error('Razorpay Checkout did not load')));
    s.onerror = () => reject(new Error('Could not load Razorpay Checkout'));
    document.body.appendChild(s);
  });
}

export function DealerPending() {
  const [rows, setRows] = useState<PendingRow[] | null>(null);
  const [picked, setPicked] = useState<string[]>(() => {
    const pre = new URLSearchParams(window.location.search).get('select');
    return pre ? [pre] : [];
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mock, setMock] = useState<{ batch: BatchStatus; checkout: Checkout } | null>(null);
  const [waiting, setWaiting] = useState<BatchStatus | null>(null);

  const load = useCallback(() => {
    api<{ items: PendingRow[] }>('/dealer/pending')
      .then((r) => {
        setRows(r.items);
        setPicked((p) => p.filter((id) => r.items.some((x) => x.requestId === id && !x.inProgress)));
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(load, [load]);

  const payable = (rows ?? []).filter((r) => !r.inProgress);
  const selected = (rows ?? []).filter((r) => picked.includes(r.requestId));
  const total = selected.reduce((n, r) => n + r.amountPaise, 0);
  const allPicked = payable.length > 0 && payable.every((r) => picked.includes(r.requestId));

  /** Confirmation comes only from Razorpay (webhook): poll the batch until it is no longer CREATED. */
  const waitFor = async (batch: BatchStatus) => {
    setWaiting(batch);
    for (let i = 0; i < 45; i++) {
      const b = await api<BatchStatus>(`/dealer/payment-batches/${batch.id}`).catch(() => null);
      if (b && b.status !== 'CREATED') {
        setWaiting(null);
        setMsg(
          b.status === 'PAID'
            ? { ok: true, text: `Payment ${b.publicId} received for ${b.itemCount} request(s). Invoices and receipts follow by email, one per booking.` }
            : b.status === 'PARTIALLY_APPLIED'
              ? { ok: true, text: `Payment ${b.publicId} received. Some requests were already paid: ${formatINR(b.excessPaise)} will be refunded.` }
              : { ok: false, text: `Payment ${b.publicId} ${b.status.toLowerCase()}.` },
        );
        setPicked([]);
        load();
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    setWaiting(null);
    setMsg({ ok: true, text: `We are still waiting for Razorpay to confirm ${batch.publicId}. It will show under Payments once confirmed.` });
    load();
  };

  const pay = async (ids: string[]) => {
    const items = (rows ?? []).filter((r) => ids.includes(r.requestId)).map((r) => ({ requestId: r.requestId, amountPaise: r.amountPaise }));
    if (!items.length) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ batch: BatchStatus; checkout: Checkout }>('/dealer/payment-batches', { method: 'POST', body: JSON.stringify({ items }) });
      if (r.checkout.mode === 'mock') {
        setMock(r);
        return;
      }
      const Razorpay = await loadCheckout();
      const rzp = new Razorpay({
        key: r.checkout.keyId,
        amount: r.checkout.amountPaise,
        currency: r.checkout.currency,
        order_id: r.checkout.orderId,
        name: r.checkout.name,
        description: r.checkout.description,
        prefill: r.checkout.prefill,
        notes: r.checkout.notes,
        handler: () => void waitFor(r.batch),
        modal: { ondismiss: () => { setMsg({ ok: false, text: `Payment ${r.batch.publicId} not completed. You can try again for 30 minutes; after that the requests are free again.` }); load(); } },
      });
      rzp.open();
    } catch (e) {
      const problems = e instanceof ApiError ? (e.details?.problems as { requestId: string; reason: string }[] | undefined) : undefined;
      setMsg({ ok: false, text: problems ? `${problems.length} selected payment(s) cannot be paid now (${[...new Set(problems.map((p) => p.reason.toLowerCase().replace(/_/g, ' ')))].join(', ')}). The list was refreshed.` : errText(e, 'Could not start the payment') });
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Pending payments" subtitle="Select the payments to make and pay them together in one go. Each request still gets its own invoice and receipt." />
      <Banner msg={msg} />
      {waiting && (
        <div role="status" className="rounded-lg px-space-md py-2 font-body-sm text-body-sm bg-surface-container-high text-on-surface flex items-center gap-2">
          <Icon name="hourglass_top" className="text-base" /> Waiting for Razorpay to confirm {waiting.publicId}…
        </div>
      )}
      <Card>
        <CardHeader
          title="Open payment requests"
          accent="cyan"
          subtitle={rows ? `${rows.length} OPEN • ${payable.length} PAYABLE NOW` : undefined}
          aside={
            <div className="flex flex-wrap items-center gap-space-sm">
              <span className="font-label-ui text-label-ui text-on-surface" data-testid="selection-total">
                {selected.length} selected · {formatINR(total)}
              </span>
              <Button variant="primary" icon="payments" disabled={busy || !!waiting || selected.length === 0} onClick={() => pay(picked)}>
                Pay selected
              </Button>
            </div>
          }
        />
        <Table
          head={
            <>
              <Th>
                <input type="checkbox" aria-label="Select all" checked={allPicked} disabled={payable.length === 0} onChange={(e) => setPicked(e.target.checked ? payable.map((r) => r.requestId) : [])} />
              </Th>
              <Th>Booking</Th>
              <Th>Stage</Th>
              <Th>Quote</Th>
              <Th align="right">Amount</Th>
              <Th>GST</Th>
              <Th>Sent</Th>
              <Th align="right">Age</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={rows?.length === 0 && <EmptyState icon="task_alt" title="Nothing to pay">All your payment requests are paid.</EmptyState>}
        >
          {!rows ? (
            <SkeletonRows cols={9} rows={4} />
          ) : (
            rows.map((r) => (
              <Tr key={r.requestId}>
                <Td>
                  <input type="checkbox" aria-label={`Select ${r.booking.oemBookingId} ${STAGE[r.stage]}`} disabled={!!r.inProgress} checked={picked.includes(r.requestId)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.requestId] : p.filter((x) => x !== r.requestId)))} />
                </Td>
                <Td>
                  <Link to={`/dealer/bookings/${r.booking.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{r.booking.oemBookingId}</Link>
                  {r.booking.customerName && <div className="font-body-sm text-body-sm text-on-surface-variant">{r.booking.customerName}</div>}
                </Td>
                <Td>{STAGE[r.stage]}</Td>
                <Td className="font-data-mono text-data-mono">
                  {r.quote ? (
                    r.quote.hasPdf ? (
                      <a href={`/api/v1/dealer/requests/${r.requestId}/quote.pdf`} className="text-secondary hover:underline inline-flex items-center gap-1">
                        <Icon name="picture_as_pdf" className="text-base" />
                        {r.quote.number ?? 'Quote'}
                      </a>
                    ) : (
                      <span className="text-on-surface-variant">{r.quote.number ?? '—'}</span>
                    )
                  ) : (
                    <span className="text-outline">—</span>
                  )}
                </Td>
                <Td align="right"><Money paise={r.amountPaise} className="text-on-surface" /></Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{r.taxablePaise != null && r.gstPaise != null ? `${formatINR(r.taxablePaise)} + ${formatINR(r.gstPaise)} (${r.gstRate ?? 18}%)` : '—'}</Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{formatDate(r.sentAt)}</Td>
                <Td align="right" className={cx('font-data-mono text-data-mono', r.ageDays > 30 ? 'text-error' : r.ageDays > 15 ? 'text-bb-status-preparing' : 'text-on-surface-variant')}>{r.ageDays} d</Td>
                <Td align="right">
                  {r.inProgress ? (
                    <StatusChip tone="warning" title={`Bulk payment ${r.inProgress.publicId}`}>Payment in progress</StatusChip>
                  ) : (
                    <Button size="sm" variant="soft" disabled={busy || !!waiting} onClick={() => pay([r.requestId])}>
                      Pay
                    </Button>
                  )}
                </Td>
              </Tr>
            ))
          )}
        </Table>
      </Card>

      {mock && (
        <Dialog
          title={`Test checkout • ${mock.batch.publicId}`}
          onClose={() => { setMock(null); load(); }}
          footer={
            <>
              <Button variant="ghost" onClick={async () => { const b = mock.batch; setMock(null); await api(`/dealer/payment-batches/${b.id}/simulate`, { method: 'POST', body: JSON.stringify({ outcome: 'failure' }) }); setMsg({ ok: false, text: `Payment ${b.publicId} failed (simulated). You can try again for 30 minutes.` }); load(); }}>
                Simulate failure
              </Button>
              <Button variant="primary" icon="check" onClick={async () => { const b = mock.batch; setMock(null); await api(`/dealer/payment-batches/${b.id}/simulate`, { method: 'POST', body: JSON.stringify({ outcome: 'success' }) }); void waitFor(b); }}>
                Pay {formatINR(mock.checkout.amountPaise)}
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">Mock mode: no real Razorpay. This stands in for Razorpay Checkout for {mock.batch.itemCount} request(s).</p>
        </Dialog>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Payments, invoices, refunds */

type DealerPayment = { id: string; razorpayPaymentId: string; kind: 'SINGLE' | 'BULK'; batch: { publicId: string; excessPaise: number } | null; status: string; method: string | null; amountPaise: number; refundedPaise: number; capturedAt: string | null; settlement?: SettlementStatus; covers: { bookingId: string; publicId: string; stage: Stage; amountPaise: number; invoice: { id: string; invoiceNumber: string } | null }[] };
type Paged<T> = { items: T[]; total: number; totalPages: number };

export function DealerPayments() {
  const [page, setPage] = useState(1);
  const [list, setList] = useState<Paged<DealerPayment> | null>(null);
  useEffect(() => {
    api<Paged<DealerPayment>>(`/dealer/payments?page=${page}`).then(setList).catch(() => setList({ items: [], total: 0, totalPages: 1 }));
  }, [page]);
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Payments" subtitle="Your single and bulk payments, and which bookings each one paid." />
      <Card>
        <Table head={<><Th>Date</Th><Th>Payment</Th><Th align="right">Amount</Th><Th>Covers</Th><Th>Status</Th></>} empty={list?.items.length === 0 && <EmptyState icon="payments" title="No payments yet" />}>
          {!list ? (
            <SkeletonRows cols={5} rows={4} />
          ) : (
            list.items.map((p) => (
              <Tr key={p.id}>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">
                  {formatDateTime(p.capturedAt)}
                  <div className="mt-1">
                    <SettlementChip s={p.settlement} />
                  </div>
                </Td>
                <Td>
                  <div className="font-data-mono text-data-mono text-on-surface">{p.razorpayPaymentId}</div>
                  {p.batch ? <StatusChip tone="info">Bulk {p.batch.publicId}</StatusChip> : <span className="font-body-sm text-body-sm text-outline">Single • {p.method ?? 'online'}</span>}
                </Td>
                <Td align="right">
                  <Money paise={p.amountPaise} className="text-on-surface" />
                  {p.refundedPaise > 0 && <div className="font-data-mono text-data-mono text-error">−{formatINR(p.refundedPaise)}</div>}
                </Td>
                <Td>
                  <ul className="font-body-sm text-body-sm">
                    {p.covers.map((c) => (
                      <li key={`${c.publicId}-${c.stage}`}>
                        <Link to={`/dealer/bookings/${c.publicId}`} className="text-secondary hover:underline">{c.bookingId}</Link> • {STAGE[c.stage]} • {formatINR(c.amountPaise)}
                        {c.invoice && <span className="text-on-surface-variant"> • {c.invoice.invoiceNumber}</span>}
                      </li>
                    ))}
                    {p.batch && p.batch.excessPaise > 0 && <li className="text-bb-status-preparing">{formatINR(p.batch.excessPaise)} already paid via link: refunded</li>}
                  </ul>
                </Td>
                <Td><StatusChip tone={p.status === 'CAPTURED' ? 'success' : 'warning'}>{p.status.replace('_', ' ')}</StatusChip></Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="payments" onPage={setPage} />}
      </Card>
    </div>
  );
}

type DealerInvoice = { id: string; invoiceNumber: string; createdAt: string; bookingId: string; publicId: string; stage: Stage; taxablePaise: number; gstPaise: number; totalPaise: number; hasPdf: boolean; batch: { publicId: string } | null };

export function DealerInvoices() {
  const [f, setF] = useState({ from: '', to: '', q: '', stage: '' });
  const [page, setPage] = useState(1);
  const [list, setList] = useState<Paged<DealerInvoice> | null>(null);
  useEffect(() => {
    const qs = new URLSearchParams({ page: String(page), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())) });
    const t = setTimeout(() => api<Paged<DealerInvoice>>(`/dealer/invoices?${qs}`).then(setList).catch(() => setList({ items: [], total: 0, totalPages: 1 })), 250);
    return () => clearTimeout(t);
  }, [f, page]);
  const set = (k: keyof typeof f, v: string) => {
    setF({ ...f, [k]: v });
    setPage(1);
  };
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Invoices" subtitle="One tax invoice per paid request, billed to your dealership." />
      <Card>
        <div className="p-space-md grid grid-cols-2 md:grid-cols-4 gap-space-sm">
          <Input id="invFrom" type="date" label="From" value={f.from} onChange={(e) => set('from', e.target.value)} />
          <Input id="invTo" type="date" label="To" value={f.to} onChange={(e) => set('to', e.target.value)} />
          <Input id="invQ" label="Booking" value={f.q} onChange={(e) => set('q', e.target.value)} placeholder="Booking ID" />
          <Select id="invStage" label="Stage" value={f.stage} onChange={(e) => set('stage', e.target.value)}>
            <option value="">All</option>
            <option value="SURVEY">Survey</option>
            <option value="INSTALLATION_KIT">Installation Kit</option>
          </Select>
        </div>
        <Table head={<><Th>Invoice</Th><Th>Date</Th><Th>Booking</Th><Th>Stage</Th><Th align="right">Taxable</Th><Th align="right">GST</Th><Th align="right">Total</Th><Th align="right">PDF</Th></>} empty={list?.items.length === 0 && <EmptyState icon="receipt_long" title="No invoices" />}>
          {!list ? (
            <SkeletonRows cols={8} rows={4} />
          ) : (
            list.items.map((i) => (
              <Tr key={i.id}>
                <Td className="font-data-mono text-data-mono text-on-surface">{i.invoiceNumber}{i.batch && <div className="font-body-sm text-body-sm text-on-surface-variant">Bulk {i.batch.publicId}</div>}</Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{formatDate(i.createdAt)}</Td>
                <Td><Link to={`/dealer/bookings/${i.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{i.bookingId}</Link></Td>
                <Td>{STAGE[i.stage]}</Td>
                <Td align="right"><Money paise={i.taxablePaise} /></Td>
                <Td align="right"><Money paise={i.gstPaise} /></Td>
                <Td align="right"><Money paise={i.totalPaise} className="text-on-surface" /></Td>
                <Td align="right">{i.hasPdf ? <a href={`/api/v1/dealer/invoices/${i.id}/pdf`}><Button size="sm" variant="soft" icon="download">PDF</Button></a> : <span className="font-body-sm text-body-sm text-outline">Soon</span>}</Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="invoices" onPage={setPage} />}
      </Card>
    </div>
  );
}

type DealerRefund = { id: string; status: string; amountPaise: number; reason: string; bookingId: string | null; publicId: string | null; stage: Stage | null; batch: { publicId: string } | null; razorpayRefundId: string | null; createdAt: string; processedAt: string | null; creditNote: { number: string | null; hasPdf: boolean } | null };
const REFUND_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'muted'> = { REQUESTED: 'warning', APPROVED: 'info', PROCESSING: 'info', PROCESSED: 'success', REJECTED: 'muted', FAILED: 'danger' };

export function DealerRefunds() {
  const [page, setPage] = useState(1);
  const [list, setList] = useState<Paged<DealerRefund> | null>(null);
  useEffect(() => {
    api<Paged<DealerRefund>>(`/dealer/refunds?page=${page}`).then(setList).catch(() => setList({ items: [], total: 0, totalPages: 1 }));
  }, [page]);
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Refunds" subtitle="Refunds on your payments and their status (view only)." />
      <Card>
        <Table head={<><Th>Raised</Th><Th>Booking</Th><Th align="right">Amount</Th><Th>Reason</Th><Th>Status</Th><Th>Processed</Th><Th>Credit note</Th></>} empty={list?.items.length === 0 && <EmptyState icon="currency_exchange" title="No refunds" />}>
          {!list ? (
            <SkeletonRows cols={7} rows={3} />
          ) : (
            list.items.map((r) => (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{formatDate(r.createdAt)}</Td>
                <Td>{r.publicId ? <Link to={`/dealer/bookings/${r.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{r.bookingId}</Link> : r.batch ? `Bulk ${r.batch.publicId}` : '—'}{r.stage && <div className="font-body-sm text-body-sm text-on-surface-variant">{STAGE[r.stage]}</div>}</Td>
                <Td align="right"><Money paise={r.amountPaise} className="text-on-surface" /></Td>
                <Td className="font-body-sm text-body-sm max-w-[320px]">{r.reason}</Td>
                <Td><StatusChip tone={REFUND_TONE[r.status] ?? 'muted'}>{r.status}</StatusChip></Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{r.processedAt ? formatDate(r.processedAt) : '—'}</Td>
                <Td className="font-data-mono text-data-mono">{r.creditNote?.hasPdf ? <a href={`/api/v1/dealer/refunds/${r.id}/credit-note.pdf`} className="text-secondary hover:underline">{r.creditNote.number ?? 'PDF'}</a> : <span className="text-outline">{r.creditNote?.number ?? '—'}</span>}</Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="refunds" onPage={setPage} />}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Statement */

type StatementData = { period: { from: string; to: string }; columns: { key: string; label: string; type: string }[]; count: number; rows: Record<string, string | number | null>[]; totals: Record<string, number> };

export function DealerReports() {
  const { selectedOem } = useOem();
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today });
  const [d, setD] = useState<StatementData | null>(null);
  const qs = useMemo(() => new URLSearchParams({ from: f.from, to: f.to }).toString(), [f]);
  useEffect(() => {
    setD(null);
    api<StatementData>(`/dealer/statement?${qs}`).then(setD).catch(() => setD(null));
  }, [qs]);
  const cell = (type: string, v: string | number | null) => (v == null ? '' : type === 'money' ? formatINR(Number(v)) : type === 'datetime' ? formatDateTime(String(v)) : String(v));
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Statement"
        subtitle={`Payments, invoices and refunds for your dealership${selectedOem ? ` (${selectedOem.name})` : ''}, plus what is still open.`}
        actions={
          <div className="flex gap-space-sm">
            <a href={`/api/v1/dealer/statement?${qs}&format=csv`}><Button icon="download">CSV</Button></a>
            <a href={`/api/v1/dealer/statement?${qs}&format=pdf`}><Button icon="picture_as_pdf">PDF</Button></a>
          </div>
        }
      />
      <Card>
        <div className="p-space-md flex flex-wrap gap-space-sm">
          <Input id="stFrom" type="date" label="From" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          <Input id="stTo" type="date" label="To" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </div>
        {d && (
          <div className="px-space-md pb-space-sm grid grid-cols-2 md:grid-cols-4 gap-space-sm">
            {(['invoiced', 'paid', 'refunded', 'outstanding'] as const).map((k) => (
              <div key={k} className="rounded-lg bg-surface-container px-space-md py-2">
                <span className="font-label-caps text-label-caps text-on-surface-variant block">{k.toUpperCase()}</span>
                <Money paise={d.totals[k] ?? 0} className="text-on-surface" />
              </div>
            ))}
          </div>
        )}
        <Table head={<>{(d?.columns ?? []).map((c) => <Th key={c.key} align={c.type === 'money' ? 'right' : 'left'}>{c.label}</Th>)}</>} empty={d?.rows.length === 0 && <EmptyState icon="description" title="Nothing in this period" />}>
          {!d ? (
            <SkeletonRows cols={9} rows={4} />
          ) : (
            d.rows.map((r, i) => (
              <Tr key={i}>
                {d.columns.map((c) => (
                  <Td key={c.key} align={c.type === 'money' ? 'right' : 'left'} className={c.type === 'money' || c.type === 'datetime' ? 'font-data-mono text-data-mono' : undefined}>
                    {cell(c.type, r[c.key] ?? null)}
                  </Td>
                ))}
              </Tr>
            ))
          )}
        </Table>
        {d && d.count > d.rows.length && <p className="p-space-md font-body-sm text-body-sm text-on-surface-variant">Showing the first {d.rows.length} of {d.count} lines. Download CSV or PDF for all.</p>}
      </Card>
    </div>
  );
}
