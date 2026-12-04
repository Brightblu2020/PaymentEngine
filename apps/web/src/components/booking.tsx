import { useAuth } from '../lib/auth';
import { useEffect, useRef, useState } from 'react';
import { api, type DealerOption, type StageDetail, type StageStatus, type TimelineEvent } from '../lib/api';
import { formatDate, formatDateTime, formatINR } from '../lib/format';
import { EVENT_LABEL, STAGE_STATUS } from '../lib/status';
import { LastFailure, PaymentList, RequestList } from './payments';
import { Button, Card, FieldError, Icon, StatusChip, cx } from './ui';

export function StageStatusChip({ status }: { status: StageStatus | null }) {
  if (!status) return <span className="text-outline">—</span>;
  const s = STAGE_STATUS[status];
  return (
    <StatusChip tone={s.tone} icon={s.icon}>
      {s.label}
    </StatusChip>
  );
}

const STAGE_META = {
  SURVEY: { eyebrow: 'STAGE 1', title: 'Site Survey', icon: 'fact_check', iconBox: 'bg-bb-status-available/15 text-bb-status-available' },
  INSTALLATION_KIT: { eyebrow: 'STAGE 2', title: 'Installation Kit', icon: 'ev_station', iconBox: 'bg-primary-container/20 text-primary' },
} as const;

/** One payment stage on the Booking Detail page. */
export function StageCard({ stage, canWrite, kitPaid, onSend, onChanged }: { stage: StageDetail; canWrite: boolean; kitPaid: boolean; onSend: () => void; onChanged: (msg: string) => void }) {
  const { can } = useAuth();
  const meta = STAGE_META[stage.stage];
  const locked = stage.status === 'LOCKED';
  const paid = !!stage.paidAt;
  const lastRequest = stage.paymentRequests[0];
  const invoice = stage.payments.find((p) => p.invoice)?.invoice;

  return (
    <Card className={cx('p-space-lg flex flex-col justify-between gap-space-md', locked && 'bg-surface-container-lowest/80')}>
      <div className="flex flex-col gap-space-md">
        <div className="flex items-start justify-between gap-space-sm">
          <div className="flex items-center gap-space-sm">
            <div className={cx('w-10 h-10 rounded-lg grid place-items-center', locked ? 'bg-surface-container-high text-outline' : meta.iconBox)}>
              <Icon name={locked ? 'lock' : meta.icon} className="text-xl" />
            </div>
            <div className="flex flex-col">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{meta.eyebrow}</span>
              <h2 className="font-headline-md text-headline-md text-on-surface">{meta.title}</h2>
            </div>
          </div>
          <StageStatusChip status={stage.status} />
        </div>

        <div className="p-space-md rounded-lg bg-surface-container-lowest flex flex-wrap items-baseline justify-between gap-space-sm">
          <div className="flex flex-col">
            <span className="font-label-caps text-label-caps text-on-surface-variant">{paid ? 'AMOUNT PAID' : 'AMOUNT DUE'}</span>
            <span className={cx('font-headline-lg text-headline-lg font-bold', locked ? 'text-outline' : 'text-on-surface')}>{formatINR(stage.gst.totalPaise)}</span>
          </div>
          <div className="flex flex-col text-right">
            <span className="font-data-mono text-data-mono text-on-surface-variant">Taxable value: {formatINR(stage.gst.taxablePaise)}</span>
            <span className="font-data-mono text-data-mono text-secondary">
              GST {stage.gst.ratePercent}%: {formatINR(stage.gst.gstPaise)}
            </span>
            <span className="font-label-caps text-label-caps text-outline mt-0.5">GST {stage.gst.mode}</span>
          </div>
        </div>

        {locked && (
          <div className="p-space-sm rounded-lg bg-surface-container-high/60 flex items-start gap-space-sm">
            <Icon name="lock_clock" className="text-bb-status-preparing text-lg mt-0.5" />
            <div className="flex flex-col">
              <span className="font-label-ui text-label-ui text-bb-status-preparing">Unlocks when Survey is paid</span>
              <span className="font-body-sm text-body-sm text-on-surface-variant">The kit payment cannot be requested until the Survey payment is received.</span>
            </div>
          </div>
        )}
        {stage.stage === 'INSTALLATION_KIT' && !locked && stage.unlockedAt && !paid && (
          <div className="p-space-sm rounded-lg bg-surface-container flex items-start gap-space-sm">
            <Icon name="verified" className="text-bb-status-available text-lg mt-0.5" />
            <div className="flex flex-col">
              <span className="font-label-ui text-label-ui text-bb-status-available">Kit payment unlocked</span>
              <span className="font-body-sm text-body-sm text-on-surface">Survey paid on {formatDate(stage.unlockedAt)}.</span>
            </div>
          </div>
        )}

        {stage.lastFailure && <LastFailure failure={stage.lastFailure} />}

        <div className="grid grid-cols-2 gap-space-sm bg-surface-container-lowest p-space-sm rounded-lg">
          <Meta label="PAYMENT REQUEST" value={lastRequest ? `${lastRequest.status} • Link` : 'Not sent yet'} />
          <Meta label="LAST SENT" value={formatDate(lastRequest?.lastSentAt)} />
          <Meta label="PAID ON" value={formatDateTime(stage.paidAt)} />
          <Meta label="INVOICE" value={invoice ? invoice.invoiceNumber : paid ? 'Being prepared' : '—'} muted={!invoice} />
        </div>

        <RequestList requests={stage.paymentRequests} canWrite={canWrite} onChanged={onChanged} />
        <PaymentList payments={stage.payments} canRefund={canWrite} kitPaid={kitPaid} isSurvey={stage.stage === 'SURVEY'} onChanged={onChanged} />
      </div>

      {!paid && !locked && canWrite && can('requests.send') && (
        <div className="flex flex-wrap items-center justify-between gap-space-sm pt-space-sm">
          <Button variant="primary" icon="send" disabled={!stage.canRequest.allowed} onClick={onSend}>
            Send payment request
          </Button>
          {!stage.canRequest.allowed && stage.canRequest.message && <span className="font-data-mono text-data-mono text-on-surface-variant">{stage.canRequest.message}</span>}
        </div>
      )}
    </Card>
  );
}

function Meta({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <span className={cx('font-data-mono text-data-mono truncate', muted ? 'text-outline' : 'text-on-surface')}>{value}</span>
    </div>
  );
}

/* ---------- Timeline ---------- */

const FIELD_LABEL: Record<string, string> = {
  customerName: 'Name',
  phone: 'Phone',
  email: 'Email',
  address: 'Address',
  city: 'City',
  state: 'State',
  pincode: 'Pincode',
  carModel: 'Car model',
  chargerSku: 'Charger SKU',
  dealerId: 'Dealer',
  remarks: 'Remarks',
  caseId: 'Case ID',
  expectedDeliveryDate: 'Expected delivery',
};

/** An Admin approved a refund they raised themselves. */
const isSelfApproved = (e: TimelineEvent) => e.type === 'REFUND_APPROVED' && ((e.detail ?? {}) as { after?: { selfApproved?: boolean } }).after?.selfApproved === true;

function describe(e: TimelineEvent): string | null {
  const d = (e.detail ?? {}) as Record<string, unknown>;
  const after = (d.after ?? {}) as Record<string, unknown>;
  const before = (d.before ?? {}) as Record<string, unknown>;
  switch (e.type) {
    case 'BOOKING_UPDATED':
      return Object.keys(after)
        .map((k) => `${FIELD_LABEL[k] ?? k}: ${k === 'dealerId' ? 'changed' : `${String(before[k] ?? '—')} → ${String(after[k] ?? '—')}`}`)
        .join(' • ');
    case 'STAGE_CREATED':
      return `${after.stage === 'SURVEY' ? 'Survey' : 'Installation Kit'} created as ${String(after.status)} • ${formatINR(Number(after.amountPaise ?? 0))}`;
    case 'REQUEST_CREATED':
    case 'REQUEST_SENT':
    case 'PAYMENT_RECEIVED':
    case 'REQUEST_CANCELLED':
      return `${d.stage === 'SURVEY' ? 'Survey' : 'Installation Kit'} • ${formatINR(Number(d.amountPaise ?? 0))} • Razorpay link`;
    case 'PAYMENT_CAPTURED':
      return `${formatINR(Number(after.amountPaise ?? 0))} • ${String(after.razorpayPaymentId ?? '')}${after.method ? ` • ${String(after.method).toUpperCase()}` : ''}`;
    case 'PAYMENT_FAILED':
      return after.errorReason ? String(after.errorReason) : null;
    case 'PAYMENT_REQUEST_CREATED':
      return `${after.stage === 'SURVEY' ? 'Survey' : 'Installation Kit'} • Razorpay link • ${formatINR(Number(after.amountPaise ?? 0))} • GST ${String(after.gstMode ?? '').toLowerCase()}`;
    case 'PAYMENT_REQUEST_SENT':
    case 'PAYMENT_REQUEST_RESENT':
      return Array.isArray(after.to) ? `To ${(after.to as string[]).join(', ')}` : null;
    case 'PAYMENT_REQUEST_CANCELLED':
      return after.reason ? `Reason: ${String(after.reason).replace(/_/g, ' ').toLowerCase()}` : null;
    case 'EMAIL_SENT':
    case 'EMAIL_FAILED':
      return [String(d.template ?? '').replace(/_/g, ' ').toLowerCase(), `“${String(d.subject ?? '')}”`, d.warning ? `⚠ ${String(d.warning)}` : null, d.error ? `Error: ${String(d.error)}` : null].filter(Boolean).join(' • ');
    case 'INVOICE_CREATED':
      return `${String(after.invoiceNumber ?? '')} • ${formatINR(Number(after.totalPaise ?? 0))}`;
    case 'REFUND_REQUESTED':
      return `${formatINR(Number(after.amountPaise ?? 0))} • ${String(after.reason ?? '')}`;
    default:
      return null;
  }
}

export function Timeline({ events }: { events: TimelineEvent[] }) {
  if (events.length === 0) return <p className="font-body-sm text-body-sm text-on-surface-variant">No events yet.</p>;
  return (
    <ol className="relative pl-6 flex flex-col gap-space-md before:content-[''] before:absolute before:left-2.5 before:top-3 before:bottom-3 before:w-0.5 before:bg-surface-container-high">
      {events.map((e) => {
        const meta = EVENT_LABEL[e.type] ?? { title: e.type, tone: 'muted' as const, dot: 'bg-surface-container-high' };
        const text = describe(e);
        return (
          <li key={e.id} className="relative flex flex-col gap-1 pl-4">
            <span className={cx('absolute -left-6 top-1.5 w-3 h-3 rounded-full', meta.dot)} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-space-xs">
                <span className="font-label-ui text-label-ui text-on-surface">{meta.title}</span>
                <StatusChip tone={meta.tone}>{e.kind === 'payment' ? 'PAYMENT' : 'AUDIT'}</StatusChip>
                {isSelfApproved(e) && <StatusChip tone="warning">Self-approved</StatusChip>}
              </div>
              <span className="font-data-mono text-data-mono text-on-surface-variant">{formatDateTime(e.at)} IST</span>
            </div>
            {(text || e.actor) && (
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                {text}
                {text && e.actor ? ' • ' : ''}
                {e.actor && <span className="text-on-surface">by {e.actor}</span>}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- Dealer picker ---------- */

/** Searchable dropdown over GET /dealers?q= (active dealers only). */
export function DealerPicker({
  id,
  value,
  initialLabel,
  onChange,
  error,
  oemId,
}: {
  id: string;
  /** Only dealers active for this OEM (with its dealer code). */
  oemId?: string;
  value: string;
  initialLabel?: string;
  onChange: (dealer: DealerOption) => void;
  error?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [items, setItems] = useState<DealerOption[]>([]);
  const [selected, setSelected] = useState<string | undefined>(initialLabel);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setSelected(initialLabel), [initialLabel]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(oemId ? { oemId } : {}) });
      api<{ items: DealerOption[] }>(`/dealers${qs.toString() ? `?${qs}` : ''}`)
        .then((r) => setItems(r.items))
        .catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q, open, oemId]);

  useEffect(() => {
    const close = (ev: MouseEvent) => {
      if (box.current && !box.current.contains(ev.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  return (
    <div ref={box} className="relative">
      <label htmlFor={id} className="block mb-1.5 font-label-ui text-label-ui text-on-surface-variant">
        Dealer<span className="text-bb-blue-bright"> *</span>
      </label>
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={!!error}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'w-full bg-surface-container rounded-lg p-2.5 flex items-center justify-between text-left hover:bg-surface-container-high transition-colors shadow-control',
          error && 'ring-2 ring-bb-status-faulted',
        )}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Icon name="storefront" className="text-secondary text-base" />
          <span className={cx('font-body-md text-body-md truncate', value ? 'text-on-surface' : 'text-outline')}>{selected ?? 'Select a dealer'}</span>
        </span>
        <Icon name="expand_more" className="text-outline text-base" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full rounded-lg bg-surface-container-high shadow-overlay p-2">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search dealer name or code"
            className="w-full mb-1 bg-surface-container text-on-surface font-body-sm text-body-sm px-3 py-2 rounded outline-none focus:shadow-focus-ring"
          />
          <ul role="listbox" className="max-h-60 overflow-y-auto">
            {items.length === 0 && <li className="px-3 py-2 font-body-sm text-body-sm text-on-surface-variant">No active dealers found</li>}
            {items.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={d.id === value}
                  onClick={() => {
                    setSelected(`${d.name} (${d.dealerCode})`);
                    onChange(d);
                    setOpen(false);
                  }}
                  className={cx('w-full text-left px-3 py-2 rounded hover:bg-surface-bright flex flex-col', d.id === value && 'bg-primary-container/30')}
                >
                  <span className="font-body-md text-body-md text-on-surface">{d.name}</span>
                  <span className="font-data-mono text-data-mono text-on-surface-variant">
                    {d.dealerCode}
                    {d.state ? ` • ${d.state}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FieldError id={id} error={error} />
    </div>
  );
}
