import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { SettlementChip, SlideOver } from '../components/payments';
import { Button, Card, EmptyState, Icon, Input, PageHeader, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api, type DealerOption, type SettlementStatus } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, formatINR } from '../lib/format';
import { useOem } from '../lib/oem';

type Range = 'TODAY' | 'YESTERDAY' | 'DAY_BEFORE' | 'CUSTOM';
type Tab = 'INVOICES' | 'QUOTES' | 'CREDIT_NOTES' | 'SALES_RETURNS';
type DocRow = {
  id: string;
  type: string;
  number: string | null;
  date: string | null;
  oem: string;
  bookingId: string | null;
  publicId: string | null;
  dealer: { id: string; name: string; gstin: string | null; dealerCode: string };
  stage: 'SURVEY' | 'INSTALLATION_KIT' | null;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  paymentId: string | null;
  razorpayPaymentId: string | null;
  razorpayRefundId: string | null;
  batch: string | null;
  settlement: SettlementStatus | null;
  hasPdf: boolean;
};
type Totals = { count: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number };
type Docs = { range: { from: string; to: string }; page: number; pageSize: number; totalPages: number; totals: Totals; openFlags: { kind: string; count: number }[]; items: DocRow[] };

const TABS: { key: Tab; label: string }[] = [
  { key: 'INVOICES', label: 'Tax invoices' },
  { key: 'QUOTES', label: 'Quotes' },
  { key: 'CREDIT_NOTES', label: 'Credit notes' },
  { key: 'SALES_RETURNS', label: 'Sales returns' },
];
const RANGES: { key: Range; label: string }[] = [
  { key: 'TODAY', label: 'Today' },
  { key: 'YESTERDAY', label: 'Yesterday' },
  { key: 'DAY_BEFORE', label: 'Day before yesterday' },
  { key: 'CUSTOM', label: 'Custom range' },
];
const STAGE = { SURVEY: 'Survey', INSTALLATION_KIT: 'Kit' } as const;
const FLAG_LABEL: Record<string, string> = {
  INVOICE_MISSING: 'Payment without tax invoice',
  ZOHO_PAYMENT_MISSING: 'Zoho payment entry missing',
  ZOHO_TOTAL_MISMATCH: 'Zoho total differs',
  QUOTE_LINK_FAILED: 'Quote or link failed',
  REFUND_WITHOUT_CREDIT_NOTE: 'Refund without credit note',
  CREDIT_NOTE_WITHOUT_REFUND: 'Credit note without completed refund',
  SETTLEMENT_LATE: 'Settlement late',
  SETTLEMENT_MISSING_PAYMENT: 'Payment missing from settlement',
  SETTLEMENT_FEE_MISMATCH: 'Settlement fee mismatch',
  BULK_EXCESS_NOT_REFUNDED: 'Bulk excess not refunded',
};

/**
 * Accounts (Step 6f): every Zoho document by day (IST document date), with totals and CSV/PDF export, the open
 * reconciliation flags, and the full document chain of any payment.
 */
export function Accounts() {
  const { can } = useAuth();
  const { oems } = useOem();
  const [range, setRange] = useState<Range>('TODAY');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [tab, setTab] = useState<Tab>('INVOICES');
  const [oemId, setOemId] = useState('');
  const [dealerId, setDealerId] = useState('');
  const [page, setPage] = useState(1);
  const [dealers, setDealers] = useState<DealerOption[]>([]);
  const [data, setData] = useState<Docs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chainOf, setChainOf] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: DealerOption[] }>('/dealers').then((r) => setDealers(r.items)).catch(() => setDealers([]));
  }, []);
  const qs = useMemo(() => {
    const p = new URLSearchParams({ range, tab, page: String(page) });
    if (range === 'CUSTOM') {
      if (from) p.set('from', from);
      if (to) p.set('to', to);
    }
    if (oemId) p.set('oemId', oemId);
    if (dealerId) p.set('dealerId', dealerId);
    return p.toString();
  }, [range, from, to, tab, oemId, dealerId, page]);
  const customOk = range !== 'CUSTOM' || (!!from && !!to && from <= to);
  const load = useCallback(() => {
    if (!customOk) return;
    setError(null);
    api<Docs>(`/accounts/documents?${qs}`).then(setData).catch((e: Error) => setError(e.message));
  }, [qs, customOk]);
  useEffect(load, [load]);
  const reset = () => setPage(1);
  const t = data?.totals;
  const exportQs = qs.replace(/(^|&)page=\d+/, '');

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Accounts"
        subtitle="Zoho Books documents by day (document date, IST). Open a payment to follow its whole chain: quote, tax invoice, payment entry, refund documents and settlement."
        actions={
          can('accounts.export') && (
            <div className="flex gap-space-sm">
              <a href={`/api/v1/accounts/documents/export.csv?${exportQs}`}>
                <Button variant="soft" icon="download" disabled={!customOk}>
                  CSV
                </Button>
              </a>
              <a href={`/api/v1/accounts/documents/export.pdf?${exportQs}`}>
                <Button variant="soft" icon="picture_as_pdf" disabled={!customOk}>
                  PDF
                </Button>
              </a>
            </div>
          )
        }
      />

      <Card className="p-space-md flex flex-col gap-space-sm">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Date range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={range === r.key}
              onClick={() => { setRange(r.key); reset(); }}
              className={cx('px-space-md py-1.5 rounded-full font-label-ui text-label-ui', range === r.key ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface')}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-space-sm">
          {range === 'CUSTOM' && (
            <>
              <Input id="accFrom" label="From" type="date" value={from} onChange={(e) => { setFrom(e.target.value); reset(); }} />
              <Input id="accTo" label="To" type="date" value={to} onChange={(e) => { setTo(e.target.value); reset(); }} error={customOk ? undefined : 'From must be on or before To'} />
            </>
          )}
          <Select id="accOem" label="OEM" value={oemId} onChange={(e) => { setOemId(e.target.value); reset(); }}>
            <option value="">All OEMs in my scope</option>
            {oems.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </Select>
          <Select id="accDealer" label="Dealer" value={dealerId} onChange={(e) => { setDealerId(e.target.value); reset(); }}>
            <option value="">All dealers</option>
            {dealers.map((d) => (
              <option key={d.id} value={d.id}>{d.name} ({d.dealerCode})</option>
            ))}
          </Select>
          {data && <span className="ml-auto font-data-mono text-data-mono text-on-surface-variant">{data.range.from === data.range.to ? formatDate(data.range.from) : `${formatDate(data.range.from)} – ${formatDate(data.range.to)}`}</span>}
        </div>
      </Card>

      {t && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-space-sm">
          {(
            [
              ['DOCUMENTS', String(t.count)],
              ['TAXABLE', formatINR(t.taxablePaise)],
              ['CGST + SGST', formatINR(t.cgstPaise + t.sgstPaise)],
              ['IGST', formatINR(t.igstPaise)],
              ['TOTAL', formatINR(t.totalPaise)],
            ] as const
          ).map(([label, value]) => (
            <Card key={label} className="p-space-md flex flex-col gap-0.5">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
              <span className="font-headline-sm text-headline-sm text-on-surface">{value}</span>
            </Card>
          ))}
        </div>
      )}

      {data && data.openFlags.length > 0 && (
        <Card className="p-space-md flex flex-col gap-space-xs">
          <span className="font-label-caps text-label-caps text-on-surface-variant flex items-center gap-1">
            <Icon name="flag" className="text-base text-bb-status-preparing" /> OPEN RECONCILIATION FLAGS
          </span>
          <div className="flex flex-wrap gap-1.5">
            {data.openFlags.map((f) => (
              <Link key={f.kind} to={`/reconciliation?kind=${f.kind}`}>
                <StatusChip tone="warning">
                  {FLAG_LABEL[f.kind] ?? f.kind.replace(/_/g, ' ').toLowerCase()}: {f.count}
                </StatusChip>
              </Link>
            ))}
          </div>
          <span className="font-body-sm text-body-sm text-outline">Resolve each flag with a note in Reconciliation.</span>
        </Card>
      )}

      <Card>
        <div className="flex flex-wrap gap-1.5 p-space-md" role="tablist">
          {TABS.map((x) => (
            <button
              key={x.key}
              role="tab"
              aria-selected={tab === x.key}
              onClick={() => { setTab(x.key); reset(); }}
              className={cx('px-space-md py-1.5 rounded-full font-label-ui text-label-ui', tab === x.key ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface')}
            >
              {x.label}
            </button>
          ))}
        </div>
        {error && <p className="px-space-md pb-space-sm font-body-sm text-body-sm text-error">{error}</p>}
        <Table
          head={
            <>
              <Th>Number</Th>
              <Th>Booking</Th>
              <Th>Dealer</Th>
              <Th align="right">Taxable</Th>
              <Th align="right">GST</Th>
              <Th align="right">Total</Th>
              <Th>Payment</Th>
              <Th>Settlement</Th>
              <Th align="right">PDF</Th>
            </>
          }
          empty={data?.items.length === 0 && <EmptyState icon="receipt_long" title="No documents for these filters" />}
        >
          {!data ? (
            <SkeletonRows cols={9} rows={4} />
          ) : (
            data.items.map((r) => (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono">
                  {r.paymentId ? (
                    <button type="button" className="text-secondary hover:underline" onClick={() => setChainOf(r.paymentId)} title="Open the document chain">
                      {r.number}
                    </button>
                  ) : (
                    <span className="text-on-surface">{r.number}</span>
                  )}
                  <div className="text-outline">{r.date ? formatDate(r.date) : '—'}</div>
                </Td>
                <Td>
                  {r.publicId ? <Link to={`/bookings/${r.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{r.bookingId}</Link> : '—'}
                  <div className="font-body-sm text-body-sm text-on-surface-variant">
                    {r.oem}
                    {r.stage ? ` • ${STAGE[r.stage]}` : ''}
                  </div>
                </Td>
                <Td>
                  <span className="font-body-sm text-body-sm text-on-surface">{r.dealer.name}</span>
                  <div className="font-data-mono text-data-mono text-outline">{r.dealer.gstin ?? '—'}</div>
                </Td>
                <Td align="right" className="font-data-mono text-data-mono">{formatINR(r.taxablePaise)}</Td>
                <Td align="right" className="font-data-mono text-data-mono text-on-surface-variant">
                  {r.igstPaise > 0 ? `IGST ${formatINR(r.igstPaise)}` : `C ${formatINR(r.cgstPaise)} + S ${formatINR(r.sgstPaise)}`}
                </Td>
                <Td align="right" className="font-data-mono text-data-mono font-semibold">{formatINR(r.totalPaise)}</Td>
                <Td className="font-data-mono text-data-mono">
                  {r.razorpayPaymentId ?? '—'}
                  {r.razorpayRefundId && <div className="text-outline">refund {r.razorpayRefundId}</div>}
                  {r.batch && <div className="text-outline">batch {r.batch}</div>}
                </Td>
                <Td>{r.settlement ? <SettlementChip s={r.settlement} /> : <span className="text-outline">—</span>}</Td>
                <Td align="right">{r.hasPdf ? <a href={`/api/v1/accounts/documents/${r.id}/pdf`} className="inline-flex p-1.5 rounded hover:bg-surface-container text-on-surface-variant" aria-label={`PDF of ${r.number}`}><Icon name="picture_as_pdf" /></a> : <span className="text-outline">—</span>}</Td>
              </Tr>
            ))
          )}
        </Table>
        {data && data.totals.count > 0 && <Pagination page={page} totalPages={data.totalPages} total={data.totals.count} pageSize={data.pageSize} noun="documents" onPage={setPage} />}
      </Card>
      {chainOf && <ChainPanel paymentId={chainOf} onClose={() => setChainOf(null)} />}
    </div>
  );
}

type ChainDoc = { id: string; type: string; number: string | null; date: string | null; amountPaise: number; status: string; zohoStatus: string | null; hasPdf: boolean; error: string | null } | null;
type Chain = {
  payment: { id: string; razorpayPaymentId: string; amountPaise: number; status: string; capturedAt: string | null; batch: string | null };
  settlement: SettlementStatus & { netPaise: number | null };
  allocations: {
    id: string;
    amountPaise: number;
    requestId: string | null;
    booking: { publicId: string; oemBookingId: string; dealer: string; oem: string; stage: 'SURVEY' | 'INSTALLATION_KIT' };
    quote: ChainDoc;
    invoice: ChainDoc;
    paymentEntry: ChainDoc;
    refunds: { id: string; publicId: string; status: string; amountPaise: number; razorpayRefundId: string | null; salesReturn: ChainDoc; creditNote: ChainDoc; refundEntry: ChainDoc }[];
  }[];
};

function Step({ label, d, waiting }: { label: string; d: ChainDoc; waiting: string }) {
  return (
    <div className="flex items-start gap-space-sm">
      <Icon name={d?.status === 'CREATED' ? 'check_circle' : d?.status === 'SKIPPED' ? 'remove_circle' : d ? 'error' : 'radio_button_unchecked'} className={cx('text-base mt-0.5', d?.status === 'CREATED' ? 'text-bb-status-available' : d?.status === 'FAILED' ? 'text-error' : 'text-outline')} />
      <div className="flex-1 font-body-sm text-body-sm">
        <span className="text-on-surface-variant">{label}</span>{' '}
        {d ? (
          <>
            {d.hasPdf ? (
              <a href={`/api/v1/accounts/documents/${d.id}/pdf`} className="font-data-mono text-data-mono text-secondary hover:underline">
                {d.number ?? d.status.toLowerCase()}
              </a>
            ) : (
              <span className="font-data-mono text-data-mono text-on-surface">{d.status === 'SKIPPED' ? 'skipped' : (d.number ?? d.status.toLowerCase())}</span>
            )}
            <span className="text-outline">
              {' '}
              • {d.date ? formatDate(d.date) : '—'} • {formatINR(d.amountPaise)}
              {d.zohoStatus ? ` • ${d.zohoStatus}` : ''}
            </span>
            {d.error && <div className="text-error">{d.error}</div>}
          </>
        ) : (
          <span className="text-outline italic">{waiting}</span>
        )}
      </div>
    </div>
  );
}

/** The whole chain of one payment, per paid request. */
function ChainPanel({ paymentId, onClose }: { paymentId: string; onClose: () => void }) {
  const [c, setC] = useState<Chain | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Chain>(`/accounts/payments/${paymentId}/chain`).then(setC).catch((e: Error) => setError(e.message));
  }, [paymentId]);
  return (
    <SlideOver
      title={c ? `Payment ${c.payment.razorpayPaymentId}` : 'Payment'}
      badge={c?.payment.status}
      subtitle={c ? `${formatINR(c.payment.amountPaise)} • ${c.payment.capturedAt ? formatDateTime(c.payment.capturedAt) : '—'}${c.payment.batch ? ` • bulk ${c.payment.batch}` : ''}` : undefined}
      onClose={onClose}
      footer={null}
    >
      {!c ? (
        <p className="font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</p>
      ) : (
        <div className="flex flex-col gap-space-md">
          {c.allocations.map((a) => (
            <Card key={a.id} className="p-space-md flex flex-col gap-space-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link to={`/bookings/${a.booking.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">
                  {a.booking.oemBookingId}
                </Link>
                <span className="font-body-sm text-body-sm text-on-surface-variant">
                  {STAGE[a.booking.stage]} • {a.booking.dealer} • {a.booking.oem} • {formatINR(a.amountPaise)}
                </span>
              </div>
              <Step label="Quote" d={a.quote} waiting="no quote (sent before quotes)" />
              <Step label="Tax invoice" d={a.invoice} waiting="not created yet" />
              <Step label="Zoho payment entry" d={a.paymentEntry} waiting="not recorded yet" />
              {a.refunds.map((r) => (
                <div key={r.id} className="ml-space-md flex flex-col gap-space-xs border-l border-outline-variant pl-space-sm">
                  <span className="font-label-caps text-label-caps text-on-surface-variant">
                    REFUND {formatINR(r.amountPaise)} • {r.status}
                    {r.razorpayRefundId ? ` • ${r.razorpayRefundId}` : ''}
                  </span>
                  <Step label="Sales return" d={r.salesReturn} waiting="none" />
                  <Step label="Credit note" d={r.creditNote} waiting="not created yet" />
                  <Step label="Refund entry" d={r.refundEntry} waiting={r.status === 'PROCESSED' ? 'not recorded yet' : 'after Razorpay processes it'} />
                </div>
              ))}
            </Card>
          ))}
          <Card className="p-space-md flex flex-wrap items-center justify-between gap-2">
            <span className="font-label-caps text-label-caps text-on-surface-variant">SETTLEMENT</span>
            <SettlementChip s={c.settlement} />
            <span className="font-data-mono text-data-mono text-on-surface-variant">
              {c.settlement.settlementId ?? '—'}
              {c.settlement.utr ? ` • UTR ${c.settlement.utr}` : ''}
              {c.settlement.netPaise != null ? ` • settlement net ${formatINR(c.settlement.netPaise)}` : ''}
            </span>
          </Card>
        </div>
      )}
    </SlideOver>
  );
}
