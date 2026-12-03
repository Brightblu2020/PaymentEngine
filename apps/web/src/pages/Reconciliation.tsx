import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Pagination, PageHeader, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx, type ChipTone } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api } from '../lib/api';
import { formatDateTime, formatINR } from '../lib/format';

type Run = { id: string; type: 'AUTO' | 'MANUAL'; periodFrom: string; periodTo: string; status: string; matched: number; mismatched: number; autoResolved: number; error: string | null; runBy: string; createdAt: string; finishedAt: string | null };
type Item = { id: string; runId: string; kind: string; bookingId: string | null; publicId: string | null; razorpayId: string | null; expected: Record<string, unknown> | null; actual: Record<string, unknown> | null; status: 'OPEN' | 'RESOLVED'; note: string | null; resolvedBy: string | null; resolvedAt: string | null; createdAt: string };
type Runs = { page: number; total: number; totalPages: number; summary: { open: number; byKind: Record<string, number>; lastRun: Run | null }; items: Run[] };
type Items = { page: number; total: number; totalPages: number; items: Item[] };

const KIND: Record<string, { label: string; tone: ChipTone; icon: string }> = {
  PAID_IN_RAZORPAY_NOT_IN_DB: { label: 'Paid in Razorpay, not in DB', tone: 'danger', icon: 'sync_problem' },
  AMOUNT_MISMATCH: { label: 'Amount mismatch', tone: 'danger', icon: 'difference' },
  INVOICE_MISSING: { label: 'Payment without tax invoice', tone: 'warning', icon: 'receipt_long' },
  RECEIPT_NOT_SENT: { label: 'Receipt not sent', tone: 'warning', icon: 'unsubscribe' },
  DUPLICATE_PAYMENT_FOR_STAGE: { label: 'Duplicate payment', tone: 'danger', icon: 'content_copy' },
  REFUND_MISMATCH: { label: 'Refund mismatch', tone: 'warning', icon: 'currency_exchange' },
  SETTLEMENT_PENDING: { label: 'Settlement pending', tone: 'info', icon: 'account_balance' },
  SETTLEMENT_LATE: { label: 'Settlement late', tone: 'warning', icon: 'schedule' },
  SETTLEMENT_MISSING_PAYMENT: { label: 'Payment missing from settlement', tone: 'danger', icon: 'playlist_remove' },
  SETTLEMENT_FEE_MISMATCH: { label: 'Settlement fee mismatch', tone: 'warning', icon: 'percent' },
  BATCH_TOTAL_MISMATCH: { label: 'Bulk payment total mismatch', tone: 'danger', icon: 'difference' },
  BULK_EXCESS_NOT_REFUNDED: { label: 'Bulk excess not refunded', tone: 'warning', icon: 'currency_exchange' },
  ZOHO_PAYMENT_MISSING: { label: 'Zoho payment entry missing', tone: 'warning', icon: 'request_quote' },
  ZOHO_TOTAL_MISMATCH: { label: 'Zoho total differs', tone: 'danger', icon: 'difference' },
  REFUND_WITHOUT_CREDIT_NOTE: { label: 'Refund without credit note', tone: 'warning', icon: 'receipt_long' },
  CREDIT_NOTE_WITHOUT_REFUND: { label: 'Credit note without completed refund', tone: 'danger', icon: 'money_off' },
  QUOTE_LINK_FAILED: { label: 'Quote or link failed', tone: 'warning', icon: 'link_off' },
};

/** Shows expected/actual JSON as short "key: value" text; amounts in paise are shown in ₹. */
function Values({ v }: { v: Record<string, unknown> | null }) {
  if (!v) return <span className="text-outline">—</span>;
  return (
    <span className="flex flex-col">
      {Object.entries(v).map(([k, val]) => (
        <span key={k} className="font-data-mono text-data-mono text-on-surface-variant">
          {k.replace(/Paise$/, '')}: <span className="text-on-surface">{/paise/i.test(k) && typeof val === 'number' ? formatINR(val) : String(val ?? '—')}</span>
        </span>
      ))}
    </span>
  );
}

export function Reconciliation() {
  const [runs, setRuns] = useState<Runs | null>(null);
  const [items, setItems] = useState<Items | null>(null);
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED' | ''>('OPEN');
  // ?kind=… opens the list on one flag type (links from the Accounts screen, Step 6f).
  const [kind, setKind] = useState(() => new URLSearchParams(window.location.search).get('kind') ?? '');
  const [page, setPage] = useState(1);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resolve, setResolve] = useState<Item | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    api<Runs>('/reconciliation/runs').then(setRuns).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    const qs = new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(kind ? { kind } : {}) });
    api<Items>(`/reconciliation/items?${qs}`).then(setItems).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [page, status, kind]);
  useEffect(load, [load]);

  const runNow = async () => {
    setRunning(true);
    setMsg(null);
    try {
      const r = await api<Run>('/reconciliation/run', { method: 'POST', body: '{}' });
      setMsg({ ok: true, text: `Run finished: ${r.matched} matched, ${r.mismatched} mismatches, ${r.autoResolved} fixed automatically.` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Run failed' });
    } finally {
      setRunning(false);
    }
  };

  const s = runs?.summary;
  const last = s?.lastRun;
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Payment & Gateway Reconciliation"
        subtitle={last ? `Last run: ${formatDateTime(last.createdAt)} IST (${last.type === 'AUTO' ? 'nightly' : `manual by ${last.runBy}`}). Nightly at 02:00 IST.` : 'Runs nightly at 02:00 IST. Checks the last 7 days.'}
        actions={
          <Button variant="primary" icon="sync" disabled={running} onClick={runNow}>
            {running ? 'Running…' : 'Run reconciliation now'}
          </Button>
        }
      />
      {msg && (
        <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>
          {msg.text}
        </div>
      )}

      {s && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-space-sm">
          <Tile label="LAST RUN MATCHED" value={<Num v={last?.matched ?? 0} />} sub="payments checked clean" bar="border-bb-blue-bright" />
          <Tile label="OPEN DISCREPANCIES" value={<Num v={s.open} />} sub="need a person" bar="border-bb-status-faulted" tone={s.open ? 'text-bb-status-faulted' : undefined} />
          <Tile label="AUTO-FIXED (LAST RUN)" value={<Num v={last?.autoResolved ?? 0} />} sub="missed webhooks applied" bar="border-bb-status-available" tone="text-bb-status-available" />
          <Tile label="LAST RUN STATUS" value={last?.status ?? '—'} sub={last?.error ?? (last ? `${formatDateTime(last.periodFrom)} → ${formatDateTime(last.periodTo)}` : 'No runs yet')} bar="border-secondary-container" />
        </div>
      )}

      <Card>
        <CardHeader title="Reconciliation Run History" accent="cyan" subtitle="NIGHTLY (AUTO) AND MANUAL RUNS" />
        <Table
          head={
            <>
              <Th>Started (IST)</Th>
              <Th>Trigger</Th>
              <Th>Period</Th>
              <Th align="right">Matched</Th>
              <Th align="right">Mismatches</Th>
              <Th align="right">Auto-fixed</Th>
              <Th>Status</Th>
            </>
          }
          empty={runs?.items.length === 0 && <EmptyState icon="history" title="No runs yet">Click “Run reconciliation now”.</EmptyState>}
        >
          {!runs ? (
            <SkeletonRows cols={7} rows={3} />
          ) : (
            runs.items.slice(0, 8).map((r) => (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                <Td>
                  <StatusChip tone={r.type === 'AUTO' ? 'muted' : 'primary'}>{r.type === 'AUTO' ? 'Scheduled' : `Manual: ${r.runBy}`}</StatusChip>
                </Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">
                  {formatDateTime(r.periodFrom).slice(0, 11)} → {formatDateTime(r.periodTo).slice(0, 11)}
                </Td>
                <Td align="right" className="font-data-mono text-data-mono text-bb-status-available">
                  {r.matched}
                </Td>
                <Td align="right" className={cx('font-data-mono text-data-mono', r.mismatched ? 'text-bb-status-faulted' : '')}>
                  {r.mismatched}
                </Td>
                <Td align="right" className="font-data-mono text-data-mono">
                  {r.autoResolved}
                </Td>
                <Td>
                  <StatusChip tone={r.status === 'COMPLETED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'info'}>{r.status}</StatusChip>
                </Td>
              </Tr>
            ))
          )}
        </Table>
      </Card>

      <Card>
        <CardHeader
          title="Discrepancy Resolution Desk"
          badge={s?.open ? <StatusChip tone="danger">{s.open} OPEN</StatusChip> : undefined}
          aside={
            <div className="flex flex-wrap gap-space-sm">
              <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}>
                <option value="OPEN">Open</option>
                <option value="RESOLVED">Resolved</option>
                <option value="">All</option>
              </Select>
              <Select aria-label="Mismatch type" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
                <option value="">All types</option>
                {Object.entries(KIND).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                    {s?.byKind[k] ? ` (${s.byKind[k]})` : ''}
                  </option>
                ))}
              </Select>
            </div>
          }
        />
        <Table
          head={
            <>
              <Th>Mismatch</Th>
              <Th>Booking</Th>
              <Th>Expected (our system)</Th>
              <Th>Actual</Th>
              <Th>Status</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={items?.items.length === 0 && <EmptyState icon="task_alt" title={status === 'OPEN' ? 'No open discrepancies' : 'Nothing here'} />}
        >
          {!items ? (
            <SkeletonRows cols={6} rows={4} />
          ) : (
            items.items.map((i) => {
              const k = KIND[i.kind] ?? { label: i.kind, tone: 'muted' as const, icon: 'help' };
              return (
                <Tr key={i.id}>
                  <Td>
                    <div className="flex flex-col items-start gap-1">
                      <StatusChip tone={k.tone} icon={k.icon}>
                        {k.label}
                      </StatusChip>
                      {i.razorpayId && <span className="font-data-mono text-data-mono text-outline">{i.razorpayId}</span>}
                    </div>
                  </Td>
                  <Td>
                    {i.bookingId ? (
                      <Link to={`/bookings/${encodeURIComponent(i.publicId ?? i.bookingId)}`} className="font-data-mono text-data-mono text-bb-blue-bright hover:underline">
                        {i.bookingId}
                      </Link>
                    ) : (
                      <span className="text-outline">—</span>
                    )}
                  </Td>
                  <Td>
                    <Values v={i.expected} />
                  </Td>
                  <Td>
                    <Values v={i.actual} />
                  </Td>
                  <Td>
                    <div className="flex flex-col items-start gap-1">
                      <StatusChip tone={i.status === 'OPEN' ? 'danger' : 'success'}>{i.status}</StatusChip>
                      {i.note && (
                        <span className="font-data-mono text-data-mono text-on-surface-variant max-w-[220px]">
                          {i.note} {i.resolvedBy ? `— ${i.resolvedBy}` : ''}
                        </span>
                      )}
                    </div>
                  </Td>
                  <Td align="right">
                    {i.status === 'OPEN' && (
                      <Button size="sm" variant="soft" icon="task_alt" onClick={() => setResolve(i)}>
                        Resolve
                      </Button>
                    )}
                  </Td>
                </Tr>
              );
            })
          )}
        </Table>
        {items && items.total > 0 && <Pagination page={page} totalPages={items.totalPages} total={items.total} pageSize={20} noun="items" onPage={setPage} />}
      </Card>

      {resolve && (
        <Dialog
          title="Resolve discrepancy"
          onClose={() => setResolve(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setResolve(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={note.trim().length < 5}
                onClick={async () => {
                  try {
                    await api(`/reconciliation/items/${resolve.id}/resolve`, { method: 'POST', body: JSON.stringify({ note }) });
                    setResolve(null);
                    setNote('');
                    setMsg({ ok: true, text: 'Marked as resolved. Saved in the audit log.' });
                    load();
                  } catch (e) {
                    setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed' });
                  }
                }}
              >
                Resolve
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {KIND[resolve.kind]?.label ?? resolve.kind} {resolve.bookingId ? `• ${resolve.bookingId}` : ''}. Write what you checked or fixed (required).
          </p>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Resolution note" className="w-full bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none resize-none focus:shadow-focus-ring" />
        </Dialog>
      )}
    </div>
  );
}

function Tile({ label, value, sub, bar, tone }: { label: string; value: React.ReactNode; sub: string; bar: string; tone?: string }) {
  return (
    <div className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${bar}`}>
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <div className={cx('font-headline-lg text-headline-lg font-bold', tone ?? 'text-on-surface')}>{value}</div>
      <span className="font-data-mono text-data-mono text-on-surface-variant flex items-center gap-1">
        <Icon name="info" className="text-xs" />
        {sub}
      </span>
    </div>
  );
}
