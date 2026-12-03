import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { SlideOver } from '../components/payments';
import { Button, Card, EmptyState, PageHeader, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, formatINR } from '../lib/format';

type Timing = 'ON_TIME' | 'LATE' | 'UNKNOWN';
type SettlementRow = { id: string; expectedDate: string | null; settledAt: string | null; grossPaise: number; feesPaise: number; taxPaise: number; netPaise: number; utr: string | null; status: string; timing: Timing; zohoExpenseId: string | null; items?: number };
type List = {
  page: number;
  total: number;
  totalPages: number;
  summary: { settlements: number; grossPaise: number; feesPaise: number; taxPaise: number; netPaise: number; late: number; pendingPayments: number; pendingPaise: number; overduePayments: number };
  items: SettlementRow[];
};
type Cover = { bookingId: string; publicId: string; oem: string; dealer: string; stage: 'SURVEY' | 'INSTALLATION_KIT'; amountPaise: number; invoiceNumber: string | null };
type Detail = {
  settlement: SettlementRow;
  items: { id: string; type: 'PAYMENT' | 'REFUND' | 'ADJUSTMENT'; entityId: string; amountPaise: number; feePaise: number; taxPaise: number; matched: boolean; payment: { id: string; capturedAt: string | null; expectedDate: string | null; batch: string | null; covers: Cover[] } | null; refund: { id: string; bookingId: string | null; publicId: string | null; dealer: string | null } | null }[];
};

const TIMING: Record<Timing, { label: string; tone: 'success' | 'warning' | 'muted' }> = { ON_TIME: { label: 'On time', tone: 'success' }, LATE: { label: 'Late', tone: 'warning' }, UNKNOWN: { label: '—', tone: 'muted' } };
const STAGE = { SURVEY: 'Survey', INSTALLATION_KIT: 'Kit' } as const;

/**
 * Razorpay settlements (Step 6e): expected (T+2) vs actual date, gross, fees, GST on fees, net and UTR, with every
 * payment and refund inside a settlement. "Fetch now" pulls the last 7 days and flags late ones in Reconciliation.
 */
export function Settlements() {
  const { can } = useAuth();
  const [list, setList] = useState<List | null>(null);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), ...(status ? { status } : {}) });
    api<List>(`/settlements?${qs}`).then(setList).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [page, status]);
  useEffect(load, [load]);

  const fetchNow = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ settlements: number; items: number; added: number; findings: number; flagged: number }>('/settlements/fetch', { method: 'POST' });
      setMsg({ ok: true, text: `Fetched ${r.settlements} settlement(s) with ${r.items} line(s), ${r.added} new. ${r.flagged ? `${r.flagged} new flag(s) in Reconciliation.` : 'Nothing new to flag.'}` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Fetch failed' });
    } finally {
      setBusy(false);
    }
  };

  const s = list?.summary;
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Settlements"
        subtitle="Razorpay pays out T+2 working days. Expected vs actual date, fees and GST on fees, net and UTR, with every payment and refund inside."
        actions={
          can('settlements.fetch') && (
            <Button variant="primary" icon="sync" disabled={busy} onClick={fetchNow}>
              {busy ? 'Fetching…' : 'Fetch now'}
            </Button>
          )
        }
      />
      {msg && <p className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      {s && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-space-sm">
          {(
            [
              ['GROSS', formatINR(s.grossPaise), `${s.settlements} settlement(s)`],
              ['FEES + GST', formatINR(s.feesPaise + s.taxPaise), `${formatINR(s.feesPaise)} + ${formatINR(s.taxPaise)}`],
              ['NET TO BANK', formatINR(s.netPaise), ''],
              ['LATE', String(s.late), 'settlements after their expected date'],
              ['PENDING', String(s.pendingPayments), `${formatINR(s.pendingPaise)} • ${s.overduePayments} overdue`],
            ] as const
          ).map(([label, value, sub]) => (
            <Card key={label} className="p-space-md flex flex-col gap-0.5">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
              <span className={cx('font-headline-sm text-headline-sm', label === 'LATE' && s.late ? 'text-bb-status-preparing' : 'text-on-surface')}>{value}</span>
              {sub && <span className="font-data-mono text-data-mono text-outline">{sub}</span>}
            </Card>
          ))}
        </div>
      )}
      <Card>
        <div className="p-space-md flex gap-space-sm">
          <Select aria-label="Timing" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="ON_TIME">On time</option>
            <option value="LATE">Late</option>
          </Select>
        </div>
        <Table
          head={
            <>
              <Th>Settlement</Th>
              <Th>Expected</Th>
              <Th>Credited</Th>
              <Th align="right">Gross</Th>
              <Th align="right">Fees</Th>
              <Th align="right">GST on fees</Th>
              <Th align="right">Net</Th>
              <Th>UTR</Th>
              <Th>Status</Th>
            </>
          }
          empty={list?.items.length === 0 && <EmptyState icon="account_balance" title="No settlements yet">Use Fetch now, or wait for the daily check.</EmptyState>}
        >
          {!list ? (
            <SkeletonRows cols={9} rows={4} />
          ) : (
            list.items.map((r) => (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono">
                  <button type="button" className="text-secondary hover:underline text-left" onClick={() => setOpen(r.id)}>
                    {r.id}
                  </button>
                  <div className="text-outline">{r.items ?? 0} line(s)</div>
                </Td>
                <Td className="font-data-mono text-data-mono">{r.expectedDate ? formatDate(r.expectedDate) : '—'}</Td>
                <Td className="font-data-mono text-data-mono">{r.settledAt ? formatDateTime(r.settledAt) : '—'}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{formatINR(r.grossPaise)}</Td>
                <Td align="right" className="font-data-mono text-data-mono text-on-surface-variant">{formatINR(r.feesPaise)}</Td>
                <Td align="right" className="font-data-mono text-data-mono text-on-surface-variant">{formatINR(r.taxPaise)}</Td>
                <Td align="right" className="font-data-mono text-data-mono font-semibold">{formatINR(r.netPaise)}</Td>
                <Td className="font-data-mono text-data-mono">{r.utr ?? '—'}</Td>
                <Td>
                  <StatusChip tone={TIMING[r.timing].tone}>{TIMING[r.timing].label}</StatusChip>
                </Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="settlements" onPage={setPage} />}
      </Card>
      {open && <SettlementPanel id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SettlementPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Detail>(`/settlements/${encodeURIComponent(id)}`).then(setD).catch((e: Error) => setError(e.message));
  }, [id]);
  const s = d?.settlement;
  return (
    <SlideOver title={`Settlement ${id}`} badge={s ? TIMING[s.timing].label : undefined} subtitle={s ? `UTR ${s.utr ?? '—'} • expected ${s.expectedDate ? formatDate(s.expectedDate) : '—'} • credited ${s.settledAt ? formatDateTime(s.settledAt) : '—'}` : undefined} onClose={onClose} footer={null}>
      {!d ? (
        <p className="font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</p>
      ) : (
        <div className="flex flex-col gap-space-sm">
          <p className="font-body-sm text-body-sm text-on-surface">
            Gross {formatINR(d.settlement.grossPaise)} − fees {formatINR(d.settlement.feesPaise)} − GST {formatINR(d.settlement.taxPaise)} = <strong>{formatINR(d.settlement.netPaise)}</strong>
            {d.settlement.zohoExpenseId && <span className="text-outline"> • fees posted to Zoho</span>}
          </p>
          {d.items.map((it) => (
            <div key={it.id} className="rounded-lg bg-surface-container p-space-sm flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2 font-data-mono text-data-mono">
                <span className="flex items-center gap-2">
                  <StatusChip tone={it.type === 'PAYMENT' ? 'info' : it.type === 'REFUND' ? 'warning' : 'muted'}>{it.type.toLowerCase()}</StatusChip>
                  <span className="text-secondary">{it.entityId}</span>
                  {!it.matched && <StatusChip tone="danger">not in our records</StatusChip>}
                </span>
                <span>
                  {formatINR(it.amountPaise)} <span className="text-outline">• fee {formatINR(it.feePaise)} + GST {formatINR(it.taxPaise)}</span>
                </span>
              </div>
              {it.payment?.covers.map((c) => (
                <div key={`${c.publicId}-${c.stage}`} className="font-body-sm text-body-sm text-on-surface-variant flex flex-wrap gap-x-2">
                  <Link to={`/bookings/${c.publicId}`} className="text-secondary hover:underline">
                    {c.bookingId}
                  </Link>
                  <span>{STAGE[c.stage]}</span>
                  <span>{c.dealer}</span>
                  <span className="text-outline">{c.oem}</span>
                  <span>{formatINR(c.amountPaise)}</span>
                  <span className="font-data-mono text-data-mono">{c.invoiceNumber ?? 'no invoice yet'}</span>
                </div>
              ))}
              {it.payment && (
                <span className="font-data-mono text-data-mono text-outline">
                  Paid {it.payment.capturedAt ? formatDateTime(it.payment.capturedAt) : '—'} • expected {it.payment.expectedDate ? formatDate(it.payment.expectedDate) : '—'}
                  {it.payment.batch ? ` • bulk ${it.payment.batch}` : ''}
                </span>
              )}
              {it.refund && (
                <span className="font-body-sm text-body-sm text-on-surface-variant">
                  Refund for {it.refund.publicId ? <Link to={`/bookings/${it.refund.publicId}`} className="text-secondary hover:underline">{it.refund.bookingId}</Link> : 'bulk excess'} {it.refund.dealer ? `• ${it.refund.dealer}` : ''}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </SlideOver>
  );
}
