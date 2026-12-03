import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, getConfig, type BookingDetail, type PaymentRequestView, type PaymentView, type RequestPreview, type SettlementStatus, type StageDetail, type ZohoDocView } from '../lib/api';
import { formatDate, formatDateTime, formatINR } from '../lib/format';
import { useAuth } from '../lib/auth';
import { CHANNEL_LABEL, INVOICE_STATUS, REFUND_STATUS, REQUEST_STATUS } from '../lib/status';
import { Button, Icon, StatusChip, Tooltip, cx } from './ui';

const STAGE_TITLE = { SURVEY: 'Stage 1: Site Survey', INSTALLATION_KIT: 'Stage 2: Installation Kit' } as const;

/* ---------- Slide-over + dialog shells ---------- */

export function SlideOver({ title, badge, subtitle, onClose, footer, children }: { title: string; badge?: string; subtitle?: string; onClose: () => void; footer: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-surface-container-lowest/80 backdrop-blur-md" onClick={onClose} />
      <aside className="absolute top-0 bottom-0 right-0 w-full max-w-[640px] bg-surface-container-low shadow-2xl flex flex-col">
        <div className="px-space-xl py-space-lg bg-surface-container flex items-start justify-between gap-space-md">
          <div className="flex items-start gap-space-md">
            <div className="w-1.5 h-12 rounded-full bg-tertiary-container shadow-[0_0_12px_rgba(210,5,83,0.5)]" />
            <div>
              <div className="flex items-center gap-space-sm flex-wrap">
                <h2 className="font-headline-md text-headline-md text-on-surface">{title}</h2>
                {badge && <span className="font-label-caps text-label-caps px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container">{badge}</span>}
              </div>
              {subtitle && <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">{subtitle}</p>}
            </div>
          </div>
          <button aria-label="Close" onClick={onClose} className="w-9 h-9 rounded-lg bg-surface-container-high text-on-surface-variant hover:text-on-surface grid place-items-center">
            <Icon name="close" className="text-lg" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-space-xl py-space-lg space-y-space-xl">{children}</div>
        <div className="p-space-lg bg-surface-container flex items-center justify-end gap-space-sm shadow-[0_-4px_24px_rgba(0,0,0,0.4)]">{footer}</div>
      </aside>
    </div>
  );
}

export function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center p-space-md" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-surface-container-lowest/80 backdrop-blur-md" onClick={onClose} />
      <div className="relative w-full max-w-md bg-surface-container-low rounded-xl shadow-2xl">
        <div className="px-space-lg py-space-md bg-surface-container rounded-t-xl flex items-center justify-between">
          <h2 className="font-headline-sm text-headline-sm text-on-surface">{title}</h2>
          <button aria-label="Close" onClick={onClose} className="text-on-surface-variant hover:text-on-surface">
            <Icon name="close" className="text-lg" />
          </button>
        </div>
        <div className="p-space-lg flex flex-col gap-space-md">{children}</div>
        <div className="px-space-lg py-space-md flex justify-end gap-space-sm">{footer}</div>
      </div>
    </div>
  );
}

function StepLabel({ n, text, aside }: { n: number; text: string; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between mb-space-sm">
      <span className="font-label-caps text-label-caps text-on-surface-variant uppercase tracking-wider">
        {n}. {text}
      </span>
      {aside}
    </div>
  );
}

function Choice({ selected, disabled, onClick, children }: { selected: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onClick}
      className={cx(
        'p-space-md rounded-xl text-left transition-all relative',
        selected ? 'bg-surface-container-high ring-1 ring-bb-border-focus shadow-[0_0_16px_rgba(63,123,255,0.2)]' : 'bg-surface-container hover:bg-surface-container-high',
        disabled && 'opacity-50 cursor-not-allowed hover:bg-surface-container',
      )}
    >
      {selected && (
        <span className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-bb-status-available text-surface grid place-items-center">
          <Icon name="check" className="text-xs" />
        </span>
      )}
      {children}
    </button>
  );
}

/* ---------- Send payment request ---------- */

export function SendRequestPanel({ detail, initialStage, onClose, onSent }: { detail: BookingDetail; initialStage: StageDetail['stage']; onClose: () => void; onSent: (msg: string) => void }) {
  const [stage, setStage] = useState(initialStage);
  const [mode, setMode] = useState<'INCLUSIVE' | 'EXCLUSIVE' | null>(null);
  const [preview, setPreview] = useState<RequestPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // URL key for the API; the badge shows the OEM's booking ID.
  const bookingId = detail.booking.publicId;

  useEffect(() => {
    setError(null);
    const qs = new URLSearchParams({ channel: 'RAZORPAY_LINK', ...(mode ? { gst_mode: mode } : {}) });
    api<RequestPreview>(`/bookings/${encodeURIComponent(bookingId)}/stages/${stage}/requests/preview?${qs}`)
      .then((p) => {
        setPreview(p);
        if (!mode) setMode(p.defaultGstMode);
      })
      .catch((e: Error) => setError(e.message));
  }, [bookingId, stage, mode]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string; status: string; error: string | null; emailError: string | null }>(`/bookings/${encodeURIComponent(bookingId)}/stages/${stage}/requests`, {
        method: 'POST',
        body: JSON.stringify({ channel: 'RAZORPAY_LINK', gst_mode: mode ?? undefined }),
      });
      onSent(
        r.status === 'FAILED_QUOTE'
          ? `Request created, but the Zoho quote failed: ${r.error}. Use Retry on the stage card.`
          : r.status === 'FAILED_LINK'
            ? `Quote created, but the Razorpay link failed: ${r.error}. Use Retry on the stage card.`
            : r.emailError
              ? `Quote and link created, but the email failed: ${r.emailError}. Use Send email.`
              : 'Zoho quote and payment link sent to the dealer.',
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not send the request');
    } finally {
      setBusy(false);
    }
  };

  const g = preview?.gst;
  return (
    <SlideOver
      title="Send Payment Request"
      badge={detail.booking.oemBookingId}
      subtitle={`${detail.booking.customerName} • ${detail.dealer.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" iconRight="arrow_forward" disabled={busy || !preview?.allowed} onClick={send}>
            {busy ? 'Sending…' : `Send payment request${g ? ` (${formatINR(g.totalPaise)})` : ''}`}
          </Button>
        </>
      }
    >
      {error && (
        <div role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm flex items-center gap-2">
          <Icon name="error" className="text-base" />
          {error}
        </div>
      )}

      <div>
        <StepLabel n={1} text="Select stage" />
        <div className="grid grid-cols-2 gap-space-sm">
          {detail.stages.map((s) => {
            const paid = !!s.paidAt;
            const locked = s.status === 'LOCKED';
            return (
              <Choice key={s.stage} selected={stage === s.stage} disabled={paid || locked} onClick={() => setStage(s.stage)}>
                <span className="font-label-ui text-label-ui text-on-surface block">{STAGE_TITLE[s.stage]}</span>
                <span className="font-data-mono text-data-mono text-outline block mt-1">{formatINR(s.gst.totalPaise)} (GST {s.gst.mode.toLowerCase()})</span>
                <span className={cx('font-label-caps text-label-caps mt-2 flex items-center gap-1', paid ? 'text-bb-mint' : locked ? 'text-bb-status-preparing' : 'text-secondary-container')}>
                  <Icon name={paid ? 'check_circle' : locked ? 'lock' : 'lock_open'} className="text-xs" />
                  {paid ? 'Already paid' : locked ? 'Unlocks when Survey is paid' : 'Ready'}
                </span>
              </Choice>
            );
          })}
        </div>
      </div>

      <p className="flex items-center gap-2 font-body-sm text-body-sm text-on-surface-variant">
        <Icon name="link" className="text-primary text-base" />
        A Zoho quote will be created and emailed with the link. The dealer gets the quote PDF and a Razorpay payment link (card, UPI or net banking) that does not expire.
      </p>

      <div className="bg-surface-container rounded-xl p-space-lg">
        <StepLabel
          n={2}
          text="Amount & GST"
          aside={
            <div className="bg-surface-container-lowest p-1 rounded-lg flex items-center" role="group" aria-label="GST mode">
              {(['INCLUSIVE', 'EXCLUSIVE'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={cx('px-space-sm py-0.5 rounded font-label-caps text-label-caps', mode === m ? 'bg-primary-container text-on-primary-container' : 'text-outline hover:text-on-surface')}
                >
                  {m === 'INCLUSIVE' ? 'GST included' : 'GST on top'}
                </button>
              ))}
            </div>
          }
        />
        {g ? (
          <div className="space-y-space-sm">
            <Row label="Taxable value" value={formatINR(g.taxablePaise)} />
            <Row label={`GST (${g.ratePercent}%)`} value={`+ ${formatINR(g.gstPaise)}`} />
            <p className="font-data-mono text-data-mono text-outline pl-space-md">The invoice shows CGST + SGST if the dealer is in our state, else IGST.</p>
            <div className="mt-space-sm bg-surface-container-highest/40 p-space-md rounded-xl flex items-center justify-between">
              <span className="font-label-caps text-label-caps text-outline">TOTAL PAYABLE</span>
              <span className="font-headline-lg text-headline-lg font-bold text-secondary">{formatINR(g.totalPaise)}</span>
            </div>
            <p className="font-data-mono text-data-mono text-on-surface-variant">
              {g.mode === 'INCLUSIVE' ? 'GST is inside the stage amount.' : 'GST is added on top of the stage amount.'} The GST rate and mode are saved on this request.
            </p>
          </div>
        ) : (
          <p className="font-body-sm text-body-sm text-on-surface-variant">Loading…</p>
        )}
      </div>

      <div>
        <StepLabel n={3} text="Dealer email (read-only)" />
        <div className="relative flex items-center">
          <Icon name="lock" className="absolute left-3 text-outline text-lg" />
          <input readOnly value={preview?.to.join(', ') || 'No email on file for this dealer'} className="w-full bg-surface-container-high text-on-surface font-data-mono text-data-mono pl-10 pr-4 py-2.5 rounded-lg outline-none cursor-not-allowed" />
        </div>
      </div>

      {preview && (
        <div>
          <StepLabel n={4} text="Email preview" />
          <div className="bg-surface-container-lowest rounded-xl p-space-md space-y-space-sm">
            <div className="font-data-mono text-data-mono text-on-surface-variant space-y-1">
              <div>
                <strong className="text-outline">TO:</strong> <span className="text-on-surface">{preview.to.join(', ')}</span>
              </div>
              <div>
                <strong className="text-outline">SUBJECT:</strong> <span className="text-secondary">{preview.subject}</span>
              </div>
            </div>
            <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="w-full h-[420px] rounded-lg bg-white" />
          </div>
        </div>
      )}

      {preview && !preview.allowed && preview.reason && (
        <p className="font-body-sm text-body-sm text-bb-status-preparing flex items-center gap-1">
          <Icon name="info" className="text-base" />
          {preview.reason}
        </p>
      )}
    </SlideOver>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-on-surface-variant font-body-sm text-body-sm">{label}</span>
      <span className="font-data-mono text-data-mono text-on-surface font-semibold">{value}</span>
    </div>
  );
}

/* ---------- Requests + payments inside a stage card ---------- */

function useDevTools() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    getConfig()
      .then((c) => setOn(c.devTools))
      .catch(() => setOn(false));
  }, []);
  return on;
}

export function RequestList({ requests, canWrite, onChanged }: { requests: PaymentRequestView[]; canWrite: boolean; onChanged: (msg: string) => void }) {
  const { can } = useAuth();
  const dev = useDevTools();
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelFor, setCancelFor] = useState<PaymentRequestView | null>(null);
  const [reason, setReason] = useState('');
  const [includeReason, setIncludeReason] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (requests.length === 0) return null;

  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      onChanged(ok);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(null);
    }
  };
  const simulate = (requestId: string, event: 'paid' | 'failed') =>
    act(`${requestId}:${event}`, () => api('/dev/razorpay/simulate', { method: 'POST', body: JSON.stringify({ event, requestId }) }), `Simulated: ${event.replace('_', ' ')}`);

  return (
    <div className="flex flex-col gap-space-xs">
      <span className="font-label-caps text-label-caps text-on-surface-variant">PAYMENT REQUESTS</span>
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
      {requests.map((r) => {
        const open = r.status === 'CREATED' || r.status === 'SENT' || r.status === 'FAILED_QUOTE' || r.status === 'FAILED_LINK';
        const failed = r.status === 'FAILED_QUOTE' || r.status === 'FAILED_LINK';
        const quote = r.documents.find((d) => d.type === 'QUOTE');
        const st = REQUEST_STATUS[r.status]!;
        return (
          <div key={r.id} className={cx('rounded-lg p-space-sm flex flex-col gap-space-xs', open ? 'bg-surface-container' : 'bg-surface-container-lowest')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <Icon name="link" className="text-secondary text-base" />
                <span className="font-label-ui text-label-ui text-on-surface">{CHANNEL_LABEL[r.channel]}</span>
                <StatusChip tone={st.tone}>{st.label}</StatusChip>
              </span>
              <span className="font-data-mono text-data-mono text-on-surface">
                {formatINR(r.amountPaise)} <span className="text-outline">• GST {r.gstMode?.toLowerCase() ?? '—'}</span>
              </span>
            </div>
            <div className="font-data-mono text-data-mono text-on-surface-variant flex flex-wrap gap-x-3">
              {r.referenceId && <span>{r.referenceId}</span>}
              <span>{r.lastSentAt ? `Sent ${formatDateTime(r.lastSentAt)} (${r.sendCount}×)` : `Created ${formatDateTime(r.createdAt)}`}</span>
              {r.cancelReason && <span className="text-outline">Reason: {r.cancelReason.replace(/_/g, ' ').toLowerCase()}</span>}
              {r.shortUrl && open && !failed && (
                <a href={r.shortUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                  {r.shortUrl}
                </a>
              )}
            </div>
            {failed && r.lastError && (
              <p role="alert" className="rounded bg-bb-status-faulted/10 text-error px-space-sm py-1 font-body-sm text-body-sm flex items-center gap-1">
                <Icon name="error" className="text-base" />
                {r.status === 'FAILED_QUOTE' ? 'Quote failed' : 'Link failed'}: {r.lastError}
              </p>
            )}
            <DocumentChain docs={r.documents} quotePdf={quote?.hasPdf ? `/api/v1/payment-requests/${r.id}/quote.pdf` : null} />
            {open && (
              <div className="flex flex-wrap items-center gap-space-xs pt-1">
                {canWrite && (
                  <>
                    {can('requests.send') &&
                      (failed || (r.status === 'CREATED' && !r.shortUrl) ? (
                        <Button size="sm" icon="refresh" disabled={!!busy} onClick={() => act(`${r.id}:retry`, () => api(`/payment-requests/${r.id}/retry`, { method: 'POST' }), 'Retried: see the request status.')}>
                          Retry
                        </Button>
                      ) : (
                        <Button size="sm" icon="forward_to_inbox" disabled={!!busy} onClick={() => act(`${r.id}:resend`, () => api(`/payment-requests/${r.id}/resend`, { method: 'POST' }), 'Quote and link re-sent in the same email thread.')}>
                          {r.status === 'CREATED' ? 'Send email' : 'Resend'}
                        </Button>
                      ))}
                    {can('requests.cancel') && (
                      <Button size="sm" variant="ghost" icon="cancel" disabled={!!busy} onClick={() => setCancelFor(r)}>
                        Cancel
                      </Button>
                    )}
                  </>
                )}
                {dev && canWrite && r.status === 'SENT' && (
                  <span className="flex items-center gap-1 ml-auto">
                    <span className="font-label-caps text-label-caps text-bb-status-preparing">DEV</span>
                    <Button size="sm" variant="soft" disabled={!!busy} onClick={() => simulate(r.id, 'paid')}>
                      Simulate paid
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => simulate(r.id, 'failed')}>
                      Fail
                    </Button>
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}

      {cancelFor && (
        <Dialog
          title="Cancel payment request"
          onClose={() => setCancelFor(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCancelFor(null)}>
                Keep it
              </Button>
              <Button
                variant="primary"
                disabled={reason.trim().length < 3 || !!busy}
                onClick={() =>
                  act(`${cancelFor.id}:cancel`, () => api(`/payment-requests/${cancelFor.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason, includeReasonInEmail: includeReason }) }), 'Request cancelled. The dealer is notified by email.').then(() => {
                    setCancelFor(null);
                    setReason('');
                    setIncludeReason(false);
                  })
                }
              >
                Cancel request
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            The {CHANNEL_LABEL[cancelFor.channel]} for {formatINR(cancelFor.amountPaise)} will stop working. This is saved in the audit log.
          </p>
          <label className="font-label-ui text-label-ui text-on-surface-variant" htmlFor="cancel-reason">
            Reason
          </label>
          <input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} className="w-full bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
            <input type="checkbox" checked={includeReason} onChange={(e) => setIncludeReason(e.target.checked)} />
            Include reason in email
          </label>
          <p className="font-body-sm text-body-sm text-on-surface-variant flex items-center gap-1">
            <Icon name="mail" className="text-base text-secondary" />
            {cancelFor.sendCount > 0 ? 'Dealer will be notified by email (same thread as the booking).' : 'This request was never emailed, so no email is sent.'}
          </p>
        </Dialog>
      )}
    </div>
  );
}

export function PaymentList({ payments, canRefund, kitPaid, isSurvey, onChanged }: { payments: PaymentView[]; canRefund: boolean; kitPaid: boolean; isSurvey: boolean; onChanged: (msg: string) => void }) {
  const { user, can } = useAuth();
  const [refundFor, setRefundFor] = useState<PaymentView | null>(null);
  const [confirmSelf, setConfirmSelf] = useState<{ id: string; amountPaise: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = payments.filter((p) => p.status !== 'FAILED');
  if (shown.length === 0) return null;

  const decide = async (id: string, approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/refunds/${id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: '{}' });
      onChanged(approve ? 'Refund approved and sent to Razorpay.' : 'Refund rejected.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-space-xs">
      <span className="font-label-caps text-label-caps text-on-surface-variant">PAYMENTS</span>
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
      {shown.map((p) => {
        const inFlight = p.refunds.some((r) => r.status === 'REQUESTED' || r.status === 'APPROVED' || r.status === 'PROCESSING');
        const why = p.refundablePaise > 0 ? '' : p.status === 'REFUNDED' ? 'Fully refunded' : inFlight ? 'The rest is already in a refund request' : 'Nothing left to refund';
        return (
          <div key={p.id} className="rounded-lg bg-surface-container-lowest p-space-sm flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <StatusChip tone={p.status === 'CAPTURED' ? 'success' : 'warning'} icon={p.status === 'CAPTURED' ? 'check_circle' : 'replay'}>
                  {p.status.replace('_', ' ')}
                </StatusChip>
                <span className="font-data-mono text-data-mono text-secondary">{p.razorpayPaymentId}</span>
                {p.batch && (
                  <Link to={`/payment-batches?open=${p.batch.publicId}`} className="font-label-ui text-label-ui text-secondary hover:underline" title={`One payment of ${formatINR(p.paymentTotalPaise)} for several requests`}>
                    Paid via bulk payment {p.batch.publicId}
                  </Link>
                )}
                <SettlementChip s={p.settlement} />
              </span>
              <span className="font-data-mono text-data-mono text-on-surface font-semibold">{formatINR(p.amountPaise)}</span>
            </div>
            <div className="font-data-mono text-data-mono text-on-surface-variant flex flex-wrap gap-x-3">
              <span>{formatDateTime(p.capturedAt)}</span>
              {p.method && <span>{p.method.toUpperCase()}{p.vpa ? ` • ${p.vpa}` : ''}</span>}
              {p.amountRefundedPaise > 0 && <span className="text-tertiary">Refunded {formatINR(p.amountRefundedPaise)}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-space-xs pt-1">
              {p.invoice ? (
                <>
                  <StatusChip tone={INVOICE_STATUS[p.invoice.status]!.tone} title={INVOICE_STATUS[p.invoice.status]!.hint}>
                    {p.invoice.invoiceNumber} • {INVOICE_STATUS[p.invoice.status]!.label}
                  </StatusChip>
                  {p.invoice.hasPdf && (
                    <a href={`/api/v1/invoices/${p.invoice.id}/pdf`} className="inline-flex">
                      <Button size="sm" icon="picture_as_pdf">
                        Download PDF
                      </Button>
                    </a>
                  )}
                </>
              ) : (
                <span className="font-data-mono text-data-mono text-outline">Invoice being prepared…</span>
              )}
              {canRefund &&
                can('refunds.request') &&
                (p.refundablePaise > 0 ? (
                  <Button size="sm" variant="ghost" icon="currency_exchange" onClick={() => setRefundFor(p)}>
                    Request refund
                  </Button>
                ) : (
                  <Tooltip text={why}>
                    <Button size="sm" variant="ghost" icon="currency_exchange" disabled aria-disabled>
                      Request refund
                    </Button>
                  </Tooltip>
                ))}
            </div>
            {p.refunds.length > 0 && (
              <div className="flex flex-col gap-1 pt-1 border-t border-surface-container-high/60 mt-1">
                {p.refunds.map((r) => {
                  const st = REFUND_STATUS[r.status]!;
                  return (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={st.tone} icon={st.icon}>
                          Refund {st.label}
                        </StatusChip>
                        <span className="font-data-mono text-data-mono text-on-surface">{formatINR(r.amountPaise)}</span>
                        <span className="font-data-mono text-data-mono text-on-surface-variant">
                          by {r.requestedBy}
                          {r.approvedBy ? ` • decided by ${r.approvedBy}` : ''}
                        </span>
                        {r.kitAlreadyPaid && (
                          <StatusChip tone="warning" icon="warning">
                            Kit already paid
                          </StatusChip>
                        )}
                        {r.selfApproved && (
                          <StatusChip tone="warning" icon="how_to_reg">
                            Self-approved
                          </StatusChip>
                        )}
                      </span>
                      {r.canDecide && (
                        <span className="flex gap-1">
                          <Button
                            size="sm"
                            variant="soft"
                            icon="check"
                            disabled={busy}
                            onClick={() => (r.requestedById === user?.id ? setConfirmSelf({ id: r.id, amountPaise: r.amountPaise }) : decide(r.id, true))}
                          >
                            Approve
                          </Button>
                          <Button size="sm" variant="ghost" icon="close" disabled={busy} onClick={() => decide(r.id, false)}>
                            Reject
                          </Button>
                        </span>
                      )}
                      <span className="w-full font-body-sm text-body-sm text-on-surface-variant">“{r.reason}”{r.failureReason ? ` • ${r.failureReason}` : ''}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {refundFor && (
        <RefundPanel
          payment={refundFor}
          warnKitPaid={isSurvey && kitPaid}
          onClose={() => setRefundFor(null)}
          onDone={() => {
            setRefundFor(null);
            onChanged(user?.role === 'ADMIN' ? 'Refund requested. You can approve it yourself, or a Manager can.' : 'Refund requested. A Manager (not you) must approve it.');
          }}
        />
      )}
      {confirmSelf && (
        <Dialog
          title="Approve your own refund?"
          onClose={() => setConfirmSelf(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmSelf(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon="check"
                disabled={busy}
                onClick={() => {
                  const id = confirmSelf.id;
                  setConfirmSelf(null);
                  void decide(id, true);
                }}
              >
                Approve {formatINR(confirmSelf.amountPaise)}
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">You raised this refund. Approve it yourself?</p>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-2">It is saved as self-approved in the audit log and shows a "Self-approved" badge.</p>
        </Dialog>
      )}
    </div>
  );
}

function RefundPanel({ payment, warnKitPaid, onClose, onDone }: { payment: PaymentView; warnKitPaid: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Partial refunds are parked: the request is always for the full refundable balance.
  const amountPaise = payment.refundablePaise;
  const valid = Number.isFinite(amountPaise) && amountPaise > 0 && amountPaise <= payment.refundablePaise && reason.trim().length >= 5;
  const pending = payment.amountPaise - payment.amountRefundedPaise - payment.refundablePaise;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // A bulk payment covers several requests: the refund is for this stage's part (allocation).
      await api(`/payments/${payment.id}/refunds`, { method: 'POST', body: JSON.stringify({ amountPaise, reason: reason.trim(), ...(payment.allocationId ? { allocationId: payment.allocationId } : {}) }) });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlideOver
      title="Request refund"
      badge={payment.razorpayPaymentId}
      subtitle="A Manager approves it (never their own request). An Admin can approve a request they raised."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="currency_exchange" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Saving…' : `Request refund of ${formatINR(Math.max(0, amountPaise || 0))}`}
          </Button>
        </>
      }
    >
      {warnKitPaid && (
        <div role="alert" className="rounded-lg bg-bb-status-preparing/15 p-space-sm flex items-start gap-space-sm">
          <Icon name="warning" className="text-bb-status-preparing text-lg" />
          <span className="font-body-sm text-body-sm text-on-surface">
            <strong>Installation Kit is already paid.</strong> Refunding the survey will not lock the kit again. The approving Manager will see this warning.
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-space-sm">
        {(
          [
            ['AMOUNT PAID', formatINR(payment.amountPaise)],
            ['ALREADY REFUNDED', formatINR(payment.amountRefundedPaise)],
            ['IN OPEN REQUESTS', formatINR(Math.max(0, pending))],
            ['REFUNDABLE NOW', formatINR(payment.refundablePaise)],
          ] as const
        ).map(([l, v]) => (
          <div key={l} className="bg-surface-container rounded-lg p-space-sm">
            <span className="font-label-caps text-label-caps text-on-surface-variant">{l}</span>
            <div className="font-headline-sm text-headline-sm text-on-surface">{v}</div>
          </div>
        ))}
      </div>
      <div className="font-data-mono text-data-mono text-on-surface-variant">
        {payment.method ? `${payment.method.toUpperCase()}${payment.vpa ? ` • ${payment.vpa}` : ''} • ` : ''}paid {formatDateTime(payment.capturedAt)}
      </div>
      <div className="flex flex-col gap-space-sm">
        <span className="font-label-caps text-label-caps text-on-surface-variant">AMOUNT</span>
        <div className="bg-surface-container rounded-lg px-space-md py-2 self-start">
          <span className="font-headline-sm text-headline-sm text-on-surface">{formatINR(amountPaise)}</span>
          <span className="font-data-mono text-data-mono text-on-surface-variant ml-2">full refundable balance</span>
        </div>
        <p className="font-data-mono text-data-mono text-outline">Partial refunds are not available for now.</p>
        {!warnKitPaid && <p className="font-data-mono text-data-mono text-outline">A full survey refund locks the Installation Kit again once Razorpay confirms it (if the kit is not paid).</p>}
      </div>
      <label className="flex flex-col gap-1">
        <span className="font-label-caps text-label-caps text-on-surface-variant">REASON (REQUIRED)</span>
        <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none resize-none focus:shadow-focus-ring" />
      </label>
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
    </SlideOver>
  );
}

export function LastFailure({ failure }: { failure: { at: string; reason: string | null } }) {
  return (
    <div className="p-space-sm rounded-lg bg-bb-status-faulted/15 flex items-start gap-space-sm">
      <Icon name="error" className="text-bb-status-faulted text-lg mt-0.5" />
      <div className="flex flex-col">
        <span className="font-label-ui text-label-ui text-error">Last attempt failed</span>
        <span className="font-body-sm text-body-sm text-on-surface-variant">
          {formatDate(failure.at)}
          {failure.reason ? ` • ${failure.reason}` : ''}. The dealer was asked to retry with the same link.
        </span>
      </div>
    </div>
  );
}

const DOC_LABEL: Record<ZohoDocView['type'], string> = { QUOTE: 'Quote', INVOICE: 'Tax invoice', CUSTOMER_PAYMENT: 'Payment entry', SALES_RETURN: 'Sales return', CREDIT_NOTE: 'Credit note', CREDIT_NOTE_REFUND: 'Refund entry' };

/** Quote → Tax invoice → (Sales return → Credit note) chain of one request; later steps show as "after payment". */
function DocumentChain({ docs, quotePdf }: { docs: ZohoDocView[]; quotePdf: string | null }) {
  const quote = docs.find((d) => d.type === 'QUOTE');
  const invoice = docs.find((d) => d.type === 'INVOICE');
  const entry = docs.find((d) => d.type === 'CUSTOMER_PAYMENT');
  const credit = docs.filter((d) => d.type === 'CREDIT_NOTE' || d.type === 'SALES_RETURN' || d.type === 'CREDIT_NOTE_REFUND');
  const step = (label: string, d: ZohoDocView | undefined, waiting: string, href?: string | null) => (
    <span className="inline-flex items-center gap-1">
      <span className="text-outline">{label}</span>
      {d ? (
        href ? (
          <a href={href} className="text-secondary hover:underline">
            {d.number ?? 'pending'}
          </a>
        ) : (
          <span className="text-on-surface">{d.number ?? 'pending'}</span>
        )
      ) : (
        <span className="text-outline italic">{waiting}</span>
      )}
      {d?.status === 'FAILED' && <span className="text-error">(failed)</span>}
      {d?.zohoStatus === 'declined' && <span className="text-outline">(declined)</span>}
    </span>
  );
  return (
    <div className="font-data-mono text-data-mono flex flex-wrap items-center gap-x-2 gap-y-1">
      <Icon name="receipt_long" className="text-outline text-base" />
      {step('Quote', quote, 'not created yet', quotePdf)}
      <Icon name="chevron_right" className="text-outline text-sm" />
      {step('Tax invoice', invoice, 'after payment', invoice?.hasPdf ? `/api/v1/invoices/${invoice.id}/pdf` : null)}
      {invoice?.date && <span className="text-outline">{formatDate(invoice.date)}</span>}
      {invoice && (
        <>
          <Icon name="chevron_right" className="text-outline text-sm" />
          {step('Payment entry', entry, invoice.status === 'CREATED' ? 'being recorded' : 'after the invoice')}
        </>
      )}
      {credit.length > 0 && (
        <>
          <Icon name="chevron_right" className="text-outline text-sm" />
          {credit.map((c) => (
            <span key={c.id}>{step(DOC_LABEL[c.type], c.status === 'SKIPPED' ? { ...c, number: 'skipped' } : c, '')}</span>
          ))}
        </>
      )}
      {quotePdf && (
        <a href={quotePdf} className="ml-auto inline-flex items-center gap-1 text-secondary hover:underline">
          <Icon name="picture_as_pdf" className="text-base" />
          View quote PDF
        </a>
      )}
    </div>
  );
}

/** Settlement status of a payment (Step 6e): settled (with UTR), pending until the expected date, or late. */
export function SettlementChip({ s }: { s: SettlementStatus | undefined }) {
  if (!s) return null;
  const when = s.expectedDate ? formatDate(s.expectedDate) : '—';
  if (s.status === 'SETTLED') return <StatusChip tone="success" icon="account_balance" title={`Settlement ${s.settlementId ?? ''}${s.utr ? ` • UTR ${s.utr}` : ''}`}>Settled{s.settledAt ? ` ${formatDate(s.settledAt)}` : ''}</StatusChip>;
  if (s.status === 'LATE') return <StatusChip tone="warning" icon="schedule" title={`Expected ${when}`}>Settlement late (exp. {when})</StatusChip>;
  return <StatusChip tone="muted" icon="schedule" title="Razorpay settles T+2 working days">Settles {when}</StatusChip>;
}
