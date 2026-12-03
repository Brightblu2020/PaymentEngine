import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Dialog } from '../components/payments';
import { Button, Card, EmptyState, Icon, Pagination, PageHeader, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api, getConfig, type RefundList, type RefundRow } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, formatINR, initials } from '../lib/format';
import { REFUND_STATUS } from '../lib/status';
import { useOem } from '../lib/oem';

type Tab = 'all' | 'awaiting' | 'closed';

export function Refunds() {
  // With "All OEMs" selected, lists show which OEM each row belongs to.
  const showOem = !useOem().selected;
  const { user, can } = useAuth();
  /** refunds.approve: a Manager (or a user granted it) decides others' requests; an Admin decides the requests they raised. */
  const canApprove = can('refunds.approve');
  const decidesOwnOnly = user?.role === 'ADMIN';
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || (canApprove ? 'awaiting' : 'all');
  const page = Number(params.get('page') ?? '1') || 1;
  const [data, setData] = useState<RefundList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decide, setDecide] = useState<{ row: RefundRow; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [dev, setDev] = useState(false);

  useEffect(() => {
    getConfig()
      .then((c) => setDev(c.devTools))
      .catch(() => setDev(false));
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    api<RefundList>(`/refunds?tab=${tab}${page > 1 ? `&page=${page}` : ''}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [tab, page]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(ok);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const s = data?.summary;
  const tabs: { key: Tab; label: string; count?: number; show: boolean }[] = [
    { key: 'all', label: 'All requests', count: s?.all, show: true },
    { key: 'awaiting', label: 'Awaiting my approval', count: s?.awaitingMine, show: canApprove },
    { key: 'closed', label: 'Processed & rejected', count: s?.closed, show: true },
  ];

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Refunds"
        subtitle="Refunds are raised from a payment on the Booking Detail page. A Manager approves (never their own request); an Admin can approve a request they raised."
        eyebrow={
          <span className="flex items-center gap-1 text-bb-status-faulted">
            <Icon name="verified_user" className="text-xs" />
            MAKER-CHECKER • MANAGER APPROVAL REQUIRED
          </span>
        }
      />

      {s && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-sm">
          <div className="animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 border-bb-status-available">
            <span className="font-label-caps text-label-caps text-on-surface-variant">TOTAL REFUNDED</span>
            <div className="font-headline-lg text-headline-lg font-bold text-on-surface"><Money v={s.processedPaise} /></div>
            <span className="font-data-mono text-data-mono text-on-surface-variant">{s.processedCount} refunds processed</span>
          </div>
          <div className="animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 border-bb-status-faulted">
            <span className="font-label-caps text-label-caps text-bb-status-faulted">AWAITING APPROVAL</span>
            <div className="font-headline-lg text-headline-lg font-bold text-on-surface"><Money v={s.requestedPaise} /></div>
            <span className="font-data-mono text-data-mono text-on-surface-variant">{s.requestedCount} requests pending</span>
          </div>
          <div className="animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 border-bb-blue-bright">
            <span className="font-label-caps text-label-caps text-on-surface-variant">{canApprove ? 'WAITING FOR YOU' : 'YOUR ROLE'}</span>
            <div className="font-headline-lg text-headline-lg font-bold text-on-surface">{canApprove ? <Num v={s.awaitingMine} /> : user?.role}</div>
            <span className="font-data-mono text-data-mono text-on-surface-variant">
              {canApprove && !decidesOwnOnly ? 'requests you can approve' : canApprove ? 'your own requests you can approve' : 'can request refunds, not approve'}
            </span>
          </div>
        </div>
      )}

      {canApprove && !decidesOwnOnly && (s?.awaitingMine ?? 0) > 0 && tab !== 'awaiting' && (
        <Card className="p-space-md flex flex-wrap items-center justify-between gap-space-md">
          <div className="flex items-center gap-space-sm">
            <Icon name="gavel" className="text-bb-status-faulted" />
            <span className="font-label-ui text-label-ui text-on-surface">{s?.awaitingMine} refund requests are waiting for your approval</span>
          </div>
          <Button variant="primary" icon="arrow_forward" onClick={() => setParams({ tab: 'awaiting' })}>
            Review queue
          </Button>
        </Card>
      )}

      {notice && (
        <div role="status" className="rounded-lg bg-bb-status-available/15 text-bb-status-available px-space-md py-2 font-body-sm text-body-sm flex items-center justify-between">
          {notice}
          <button aria-label="Dismiss" onClick={() => setNotice(null)}>
            <Icon name="close" className="text-base" />
          </button>
        </div>
      )}
      {error && <div role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm">{error}</div>}

      <div className="flex flex-wrap items-center gap-1.5 bg-surface-container-low p-1 rounded-lg self-start" role="tablist">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setParams({ tab: t.key })}
              className={cx('px-space-md py-2 rounded-md font-label-ui text-label-ui flex items-center gap-2', tab === t.key ? 'bg-primary-container text-on-primary-container' : 'text-on-surface-variant hover:text-on-surface')}
            >
              {t.label}
              {t.count != null && <span className={cx('px-1.5 rounded-full font-label-caps text-label-caps', t.key === 'awaiting' && t.count > 0 ? 'bg-bb-status-faulted text-white' : 'bg-surface-container-highest')}>{t.count}</span>}
            </button>
          ))}
      </div>

      <Card className="flex flex-col">
        <Table
          head={
            <>
              <Th>Refund / payment</Th>
              <Th>Booking &amp; customer</Th>
              {showOem && <Th>OEM</Th>}
              <Th>Dealer</Th>
              <Th align="right">Amount</Th>
              <Th>Reason</Th>
              <Th>Requested by</Th>
              <Th>Status</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={
            !loading &&
            data?.items.length === 0 && (
              <EmptyState icon="currency_exchange" title={tab === 'awaiting' ? 'Nothing waiting for your approval' : 'No refunds here'}>
                Request a refund from a paid stage on the Booking Detail page.
              </EmptyState>
            )
          }
        >
          {loading && !data ? (
            <SkeletonRows cols={8} />
          ) : (
            data?.items.map((r) => {
              const st = REFUND_STATUS[r.status]!;
              return (
                <Tr key={r.id}>
                  <Td>
                    <div className="flex flex-col">
                      <span className="font-data-mono text-data-mono text-bb-blue-bright font-semibold">{r.razorpayRefundId ?? r.id.slice(0, 8).toUpperCase()}</span>
                      <span className="font-data-mono text-data-mono text-on-surface-variant">{r.razorpayPaymentId}</span>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col">
                      <span className="font-label-ui text-label-ui text-on-surface">{r.customerName}</span>
                      <Link to={`/bookings/${encodeURIComponent(r.publicId)}`} className="font-data-mono text-data-mono text-on-surface-variant hover:underline">
                        {r.bookingId} • {r.stage === 'SURVEY' ? 'Survey' : 'Kit'}
                      </Link>
                    </div>
                  </Td>
                  {showOem && <Td className="font-label-ui text-label-ui text-on-surface whitespace-nowrap">{r.oemName}</Td>}
                  <Td className="font-label-ui text-label-ui">{r.dealerName}</Td>
                  <Td align="right">
                    <div className="flex flex-col items-end">
                      <span className="font-data-mono text-data-mono font-semibold text-on-surface">{formatINR(r.amountPaise)}</span>
                      <span className="font-data-mono text-data-mono text-outline">{r.amountPaise === r.paymentAmountPaise ? 'Full refund' : `of ${formatINR(r.paymentAmountPaise)}`}</span>
                    </div>
                  </Td>
                  <Td className="max-w-[220px]">
                    <span className="font-body-sm text-body-sm text-on-surface-variant line-clamp-2" title={r.reason}>
                      {r.reason}
                    </span>
                    {r.failureReason && <span className="block font-data-mono text-data-mono text-error">{r.failureReason}</span>}
                    <RefundDocs r={r} canRetry={can('invoices.retry')} onRetried={load} />
                    {r.kitAlreadyPaid && (
                      <span className="block mt-1">
                        <StatusChip tone="warning" icon="warning">
                          Kit already paid
                        </StatusChip>
                      </span>
                    )}
                  </Td>
                  <Td>
                    <div className="flex items-center gap-1.5">
                      <span className="w-6 h-6 rounded-full bg-surface-container grid place-items-center font-label-caps text-[9px] text-primary">{initials(r.requestedBy.name)}</span>
                      <div className="flex flex-col">
                        <span className="font-data-mono text-data-mono text-on-surface">{r.requestedBy.name}</span>
                        <span className="font-data-mono text-data-mono text-outline">{formatDateTime(r.createdAt)}</span>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col items-start gap-1">
                      <StatusChip tone={st.tone} icon={st.icon}>
                        {st.label}
                      </StatusChip>
                      {r.approvedBy && <span className="font-data-mono text-data-mono text-outline">by {r.approvedBy}</span>}
                      {r.selfApproved && (
                        <StatusChip tone="warning" icon="how_to_reg">
                          Self-approved
                        </StatusChip>
                      )}
                    </div>
                  </Td>
                  <Td align="right">
                    <div className="flex items-center justify-end gap-1">
                      {r.canDecide && (
                        <>
                          <Button size="sm" variant="soft" icon="check" disabled={busy} onClick={() => setDecide({ row: r, approve: true })}>
                            Approve
                          </Button>
                          <Button size="sm" variant="ghost" icon="close" disabled={busy} onClick={() => setDecide({ row: r, approve: false })}>
                            Reject
                          </Button>
                        </>
                      )}
                      {canApprove && (decidesOwnOnly ? r.requestedBy.id === user?.id : r.requestedBy.id !== user?.id) && r.status === 'FAILED' && (
                        <Button size="sm" variant="soft" icon="refresh" disabled={busy} onClick={() => run(() => api(`/refunds/${r.id}/retry`, { method: 'POST' }), 'Refund sent to Razorpay again.')}>
                          Retry
                        </Button>
                      )}
                      {dev && r.status === 'PROCESSING' && (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api('/dev/razorpay/simulate', { method: 'POST', body: JSON.stringify({ event: 'refund_processed', refundId: r.id }) }), 'Simulated: refund processed.')}>
                          DEV: processed
                        </Button>
                      )}
                    </div>
                  </Td>
                </Tr>
              );
            })
          )}
        </Table>
        {data && data.total > 0 && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={data.pageSize} noun="refunds" onPage={(p) => setParams({ tab, ...(p > 1 ? { page: String(p) } : {}) })} />}
      </Card>

      {decide && (
        <Dialog
          title={decide.approve ? (decide.row.requestedBy.id === user?.id ? 'Approve your own refund?' : 'Approve refund') : 'Reject refund'}
          onClose={() => setDecide(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDecide(null)}>
                Back
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  run(
                    () => api(`/refunds/${decide.row.id}/${decide.approve ? 'approve' : 'reject'}`, { method: 'POST', body: JSON.stringify(note.trim() ? { note } : {}) }),
                    decide.approve ? 'Approved. The refund was sent to Razorpay.' : 'Refund rejected.',
                  ).then(() => {
                    setDecide(null);
                    setNote('');
                  })
                }
              >
                {decide.approve ? `Approve ${formatINR(decide.row.amountPaise)}` : 'Reject'}
              </Button>
            </>
          }
        >
          {decide.approve && decide.row.requestedBy.id === user?.id && (
            <p className="font-body-sm text-body-sm text-on-surface mb-2">You raised this refund. Approve it yourself? It is saved as self-approved in the audit log.</p>
          )}
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            {decide.row.kitAlreadyPaid && <strong className="block text-bb-status-preparing mb-1">Warning: the Installation Kit is already paid. Refunding the survey will not lock it again.</strong>}
            {decide.row.bookingId} • {decide.row.customerName ?? '—'} • requested by {decide.row.requestedBy.name}: “{decide.row.reason}”
          </p>
          <label htmlFor="decision-note" className="font-label-ui text-label-ui text-on-surface-variant">
            Note (optional)
          </label>
          <textarea id="decision-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="w-full bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none resize-none focus:shadow-focus-ring" />
        </Dialog>
      )}
    </div>
  );
}

/** Sales return → credit note (PDF) → refund entry in Zoho for one refund, with Retry when a step is stuck (Step 6d). */
function RefundDocs({ r, canRetry, onRetried }: { r: RefundRow; canRetry: boolean; onRetried: () => void }) {
  const { salesReturn, creditNote, refundEntry } = r.zoho;
  if (!salesReturn && !creditNote && !refundEntry) return null;
  const errors = [salesReturn, creditNote, refundEntry].filter((d) => d?.error && d.status !== 'CREATED').map((d) => d!.error);
  const stuck = errors.length > 0 || creditNote?.status === 'FAILED' || (r.status === 'PROCESSED' && creditNote?.status === 'CREATED' && !refundEntry);
  const tag = (label: string, d: RefundRow['zoho']['creditNote'], href?: string) =>
    d && (
      <span className="inline-flex items-center gap-1">
        <span className="text-outline">{label}</span>
        {href && d.hasPdf ? (
          <a href={href} className="text-secondary hover:underline">
            {d.number ?? 'PDF'}
          </a>
        ) : (
          <span className={d.status === 'SKIPPED' ? 'text-outline italic' : 'text-on-surface'}>{d.status === 'SKIPPED' ? 'skipped' : (d.number ?? d.status.toLowerCase())}</span>
        )}
      </span>
    );
  return (
    <div className="mt-1 flex flex-col gap-0.5 font-data-mono text-data-mono">
      <div className="flex flex-wrap items-center gap-x-2">
        {tag('SR', salesReturn)}
        {tag('CN', creditNote, `/api/v1/refunds/${r.id}/credit-note.pdf`)}
        {tag('Refund entry', refundEntry)}
      </div>
      {errors.map((e, i) => (
        <span key={i} className="font-body-sm text-body-sm text-error">
          {e}
        </span>
      ))}
      {stuck && canRetry && (
        <span>
          <Button size="sm" variant="soft" icon="refresh" onClick={() => void api(`/refunds/${r.id}/zoho-retry`, { method: 'POST' }).then(onRetried, onRetried)}>
            Retry Zoho
          </Button>
        </span>
      )}
    </div>
  );
}
