import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, CardHeader, EmptyState, Icon, PageHeader, Select, SkeletonRows, Table, Td, Th, Tr, cx } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, formatINR } from '../lib/format';

type Col = { key: string; label: string; type: 'text' | 'date' | 'datetime' | 'money' | 'number' };
type Preview = {
  type: string;
  title: string;
  note: string | null;
  period: { from: string; to: string };
  columns: Col[];
  count: number;
  rows: Record<string, string | number | null>[];
  totals: Record<string, number>;
  breakdown?: { stage: string; count: number; amount: number }[];
};

const TYPES = [
  { key: 'collections', title: 'Collections', icon: 'payments', text: 'Payments received, by stage and charger SKU, with refunds and net.' },
  { key: 'invoices', title: 'Invoice register', icon: 'receipt_long', text: 'Taxable value, CGST, SGST, IGST and total per invoice.' },
  { key: 'refunds', title: 'Refunds register', icon: 'currency_exchange', text: 'Every refund with status, reason and approver.' },
  { key: 'settlements', title: 'Razorpay settlements', icon: 'account_balance', text: 'Payouts with fees and UTR, synced by reconciliation.' },
  { key: 'pending', title: 'Pending follow-up', icon: 'schedule', text: 'Requests sent more than 7 days ago and still unpaid.' },
  { key: 'dues', title: 'Dealer dues', icon: 'account_balance_wallet', text: 'Pending per dealer: survey, kit, ageing buckets, follow-ups.' },
  { key: 'warranty', title: 'Warranty register', icon: 'verified', text: 'Every booking with warranty start, end, days left and status. Dates filter the warranty start.' },
] as const;

const cell = (c: Col, v: string | number | null) => {
  if (v == null || v === '') return '—';
  if (c.type === 'money') return formatINR(Number(v));
  if (c.type === 'date') return formatDate(String(v));
  if (c.type === 'datetime') return formatDateTime(String(v));
  return String(v);
};

/** "2026-11-01" for presets, in IST. */
const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
function preset(p: 'today' | '7d' | 'mtd' | 'lastMonth') {
  const t = istToday();
  const d = new Date(`${t}T00:00:00Z`);
  if (p === 'today') return { from: t, to: t };
  if (p === '7d') return { from: new Date(d.getTime() - 6 * 86_400_000).toISOString().slice(0, 10), to: t };
  if (p === 'mtd') return { from: `${t.slice(0, 8)}01`, to: t };
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

export function Reports() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? 'collections';
  const [data, setData] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dealers, setDealers] = useState<{ id: string; name: string }[]>([]);
  const [skus, setSkus] = useState<{ id: string; skuCode: string; modelName: string }[]>([]);

  // "channel" is ignored: old bookmarks may still carry it from before UPI QR was removed.
  const filters = new URLSearchParams([...params].filter(([k]) => k !== 'type' && k !== 'channel'));
  const fq = filters.toString();

  useEffect(() => {
    api<{ items: { id: string; name: string }[] }>('/reports/meta/dealers')
      .then((r) => setDealers(r.items))
      .catch(() => setDealers([]));
    api<{ items: { id: string; skuCode: string; modelName: string }[] }>('/charger-skus')
      .then((r) => setSkus(r.items))
      .catch(() => setSkus([]));
  }, []);

  useEffect(() => {
    setLoading(true);
    api<Preview>(`/reports/${type}${fq ? `?${fq}` : ''}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [type, fq]);

  function set(k: string, v: string) {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next);
  }
  const setRange = (r: { from: string; to: string }) => {
    const next = new URLSearchParams(params);
    next.set('from', r.from);
    next.set('to', r.to);
    setParams(next);
  };
  const exportUrl = (fmt: 'csv' | 'pdf') => `/api/v1/reports/${type}/export.${fmt}${fq ? `?${fq}` : ''}`;
  // The warranty register is not a period report: empty dates mean every warranty.
  const from = params.get('from') ?? (type === 'warranty' ? '' : (data?.period.from ?? ''));
  const to = params.get('to') ?? (type === 'warranty' ? '' : (data?.period.to ?? ''));

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Financial Reports & Exports" subtitle="Preview the first 50 rows with totals, then export as CSV (opens in Excel) or PDF. Every export is saved in the audit log." />

      <div>
        <span className="font-label-caps text-label-caps text-on-surface-variant">STEP 1: CHOOSE A REPORT</span>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-space-sm mt-space-sm">
          {TYPES.filter((t) => t.key !== 'warranty' || can('warranty.view')).map((t) => (
            <button
              key={t.key}
              onClick={() => set('type', t.key)}
              aria-pressed={type === t.key}
              className={cx(
                'text-left rounded-xl p-space-md flex flex-col gap-space-xs transition-all',
                type === t.key ? 'bg-surface-container-high ring-1 ring-bb-border-focus shadow-[0_0_16px_rgba(63,123,255,0.2)]' : 'bg-surface-container-low hover:bg-surface-container',
              )}
            >
              <span className={cx('w-9 h-9 rounded-lg grid place-items-center', type === t.key ? 'bg-primary-container text-white' : 'bg-surface-container-high text-secondary')}>
                <Icon name={t.icon} className="text-lg" />
              </span>
              <span className="font-headline-sm text-headline-sm text-on-surface">{t.title}</span>
              <span className="font-body-sm text-body-sm text-on-surface-variant">{t.text}</span>
            </button>
          ))}
        </div>
      </div>

      <Card className="p-space-md flex flex-col gap-space-md overflow-visible">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <span className="font-label-caps text-label-caps text-on-surface-variant">STEP 2: FILTERS</span>
          <div className="flex flex-wrap gap-1 bg-surface-container-lowest p-1 rounded-lg">
            {(
              [
                ['today', 'Today'],
                ['7d', 'Last 7 days'],
                ['mtd', 'This month'],
                ['lastMonth', 'Last month'],
              ] as const
            ).map(([k, l]) => {
              const r = preset(k);
              const active = r.from === from && r.to === to;
              return (
                <button key={k} onClick={() => setRange(r)} className={cx('px-3 py-1 rounded font-label-caps text-label-caps', active ? 'bg-primary-container text-on-primary-container' : 'text-on-surface-variant hover:text-on-surface')}>
                  {l}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-space-sm">
          <div className="flex items-center gap-1 bg-surface-container rounded-lg px-2 py-2">
            <Icon name="calendar_today" className="text-secondary text-base" />
            <input aria-label="From" type="date" value={from} onChange={(e) => set('from', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none [color-scheme:dark] min-w-0" />
            <span className="text-outline">–</span>
            <input aria-label="To" type="date" value={to} onChange={(e) => set('to', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none [color-scheme:dark] min-w-0" />
          </div>
          <Select aria-label="Dealer" icon="storefront" value={params.get('dealerId') ?? ''} onChange={(e) => set('dealerId', e.target.value)}>
            <option value="">All dealers</option>
            {dealers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Charger SKU" icon="ev_station" value={params.get('skuId') ?? ''} onChange={(e) => set('skuId', e.target.value)}>
            <option value="">All charger SKUs</option>
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.skuCode} – {s.modelName}
              </option>
            ))}
          </Select>
          {type !== 'warranty' && (
            <Select aria-label="Stage" icon="flag" value={params.get('stage') ?? ''} onChange={(e) => set('stage', e.target.value)}>
              <option value="">Both stages</option>
              <option value="SURVEY">Stage 1: Survey</option>
              <option value="INSTALLATION_KIT">Stage 2: Installation Kit</option>
            </Select>
          )}
        </div>
        {data?.note && (
          <p className="font-body-sm text-body-sm text-bb-status-preparing flex items-center gap-1">
            <Icon name="info" className="text-base" />
            {data.note}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-space-sm">
          <a href={exportUrl('csv')}>
            <Button icon="table_view">Download CSV</Button>
          </a>
          <a href={exportUrl('pdf')}>
            <Button variant="primary" icon="picture_as_pdf">
              Download PDF
            </Button>
          </a>
        </div>
      </Card>

      {data?.breakdown && data.breakdown.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-space-sm">
          {data.breakdown.map((b) => (
            <div key={b.stage} className="animate-rise bg-surface-container-low rounded-xl p-space-md">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{b.stage.toUpperCase()}</span>
              <div className="font-headline-md text-headline-md font-bold text-on-surface"><Money v={b.amount} /></div>
              <span className="font-data-mono text-data-mono text-on-surface-variant">{b.count} payments (net of refunds)</span>
            </div>
          ))}
        </div>
      )}

      <Card>
        <CardHeader title={data ? `${data.title} – preview` : 'Preview'} accent="cyan" subtitle={data ? `FIRST ${Math.min(50, data.rows.length)} OF ${data.count} ROWS • ${formatDate(data.period.from)} TO ${formatDate(data.period.to)}` : undefined} />
        {error ? (
          <EmptyState icon="error" title="Could not load the report">
            {error}
          </EmptyState>
        ) : (
          <Table
            head={
              <>
                {data?.columns.map((c) => (
                  <Th key={c.key} align={c.type === 'money' || c.type === 'number' ? 'right' : 'left'}>
                    {c.label}
                  </Th>
                ))}
              </>
            }
            empty={!loading && data?.rows.length === 0 && <EmptyState icon="query_stats" title="No rows for these filters" />}
          >
            {loading && !data ? (
              <SkeletonRows cols={8} />
            ) : (
              <>
                {data?.rows.map((r, i) => (
                  <Tr key={i}>
                    {data.columns.map((c) => (
                      <Td key={c.key} align={c.type === 'money' || c.type === 'number' ? 'right' : 'left'} className={cx('font-data-mono text-data-mono whitespace-nowrap', c.type === 'money' && 'text-on-surface')}>
                        {cell(c, r[c.key] ?? null)}
                      </Td>
                    ))}
                  </Tr>
                ))}
                {data && data.rows.length > 0 && (
                  <tr className="!bg-surface-container-lowest">
                    {data.columns.map((c, i) => (
                      <td key={c.key} className={cx('px-space-md py-3 font-label-ui text-label-ui whitespace-nowrap', c.type === 'money' || c.type === 'number' ? 'text-right text-secondary' : 'text-on-surface')}>
                        {i === 0 ? `TOTAL (${data.count} rows)` : c.key in data.totals ? (c.type === 'money' ? formatINR(data.totals[c.key]!) : data.totals[c.key]) : ''}
                      </td>
                    ))}
                  </tr>
                )}
              </>
            )}
          </Table>
        )}
      </Card>
    </div>
  );
}
