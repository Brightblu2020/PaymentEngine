import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { StageCard, StageStatusChip, Timeline } from '../components/booking';
import { ChargerCard } from '../components/charger';
import { CommissioningPanel } from '../components/commissioning';
import { SendRequestPanel } from '../components/payments';
import { Button, Card, EmptyState, Icon, StatusChip } from '../components/ui';
import { api, ApiError, type BookingDetail as Detail, type CommissioningView } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime } from '../lib/format';
import { OemBadge, useOem } from '../lib/oem';

function MetaTile({ icon, iconClass, label, title, sub }: { icon: string; iconClass: string; label: string; title: string | null; sub?: string | null }) {
  return (
    <div className="p-space-sm rounded-lg bg-surface-container flex flex-col gap-1 min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant flex items-center gap-1">
        <Icon name={icon} className={`text-xs ${iconClass}`} />
        {label}
      </span>
      <span className={`font-label-ui text-label-ui truncate ${title ? 'text-on-surface' : 'text-outline'}`}>{title || '—'}</span>
      {sub && <span className="font-data-mono text-data-mono text-on-surface-variant truncate">{sub}</span>}
    </div>
  );
}

export function BookingDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { oems } = useOem();
  const { user, can } = useAuth();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [filter, setFilter] = useState<'all' | 'payment' | 'audit'>('all');
  const [sendStage, setSendStage] = useState<'SURVEY' | 'INSTALLATION_KIT' | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [commissioning, setCommissioning] = useState<CommissioningView | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<Detail>(`/bookings/${encodeURIComponent(id)}`)
      .then(setData)
      .catch((e: Error) => setError({ status: e instanceof ApiError ? e.status : 0, message: e.message }));
    api<CommissioningView>(`/commissionings/by-booking/${encodeURIComponent(id)}`)
      .then(setCommissioning)
      .catch(() => setCommissioning(null));
  }, [id]);
  useEffect(load, [load]);
  // Old links use the OEM booking ID (or the uuid): move them to the canonical BK-… URL.
  useEffect(() => {
    if (data && id !== data.booking.publicId) navigate(`/bookings/${encodeURIComponent(data.booking.publicId)}`, { replace: true });
  }, [data, id, navigate]);

  // While a payment request is open, re-check every 10 s so a webhook payment shows up without a manual refresh.
  const hasOpenRequest = !!data?.stages.some((st) => st.paymentRequests.some((r) => r.status === 'SENT' || r.status === 'CREATED'));
  useEffect(() => {
    if (!hasOpenRequest) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 10_000);
    return () => clearInterval(t);
  }, [hasOpenRequest, load]);

  if (error) {
    return (
      <div className="p-space-lg">
        <Card>
          <EmptyState icon={error.status === 404 ? 'search_off' : 'error'} title={error.status === 404 ? `Booking ${id} not found` : 'Could not load this booking'}>
            {error.status === 404 ? (
              <Link to="/bookings" className="text-secondary underline">
                Back to bookings
              </Link>
            ) : (
              error.message
            )}
          </EmptyState>
        </Card>
      </div>
    );
  }
  if (!data) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">Loading booking…</div>;

  const { booking: b, dealer, stages } = data;
  const survey = stages.find((s) => s.stage === 'SURVEY');
  const kit = stages.find((s) => s.stage === 'INSTALLATION_KIT');
  const canEdit = can('bookings.edit');
  const canAct = can('requests.send', 'requests.cancel', 'refunds.request', 'refunds.approve');
  const events = data.timeline.filter((e) => filter === 'all' || e.kind === filter);
  const count = (k: 'payment' | 'audit') => data.timeline.filter((e) => e.kind === k).length;

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      {/* Breadcrumb + actions */}
      <div className="flex flex-wrap items-center justify-between gap-space-md">
        <div className="flex items-center gap-space-xs text-on-surface-variant">
          <Link to="/bookings" className="font-label-ui text-label-ui hover:text-primary">
            Bookings
          </Link>
          <Icon name="chevron_right" className="text-sm" />
          <span className="font-data-mono text-data-mono text-secondary px-space-xs py-0.5 rounded bg-surface-container-high">{b.oemBookingId}</span>
        </div>
        <div className="flex flex-wrap items-center gap-space-xs">
          <Button icon="sync" onClick={load}>
            Refresh
          </Button>
          {canEdit && (
            <Link to={`/bookings/${encodeURIComponent(b.publicId)}/edit`}>
              <Button variant="primary" icon="edit_note">
                Edit booking
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Header card */}
      <Card className="p-space-lg relative">
        <div className="absolute -right-20 -top-20 w-80 h-80 rounded-full bg-primary-container/10 blur-3xl pointer-events-none" />
        <div className="relative flex flex-col gap-space-md">
          <div className="flex flex-wrap items-center justify-between gap-space-md">
            <div className="flex items-center gap-space-md">
              <div className="w-1.5 h-10 rounded-full bg-bb-status-faulted shadow-glow-crimson" />
              <div className="flex flex-col">
                <div className="flex items-center gap-space-sm flex-wrap">
                  <h1 className="font-headline-lg text-headline-lg text-on-surface tracking-tight">{b.oemBookingId}</h1>
                  <span className="font-data-mono text-data-mono text-outline" title="Booking reference">
                    {b.publicId}
                  </span>
                  <span className="px-space-xs py-0.5 rounded bg-surface-container-high" title={`OEM: ${data.oem.name} (${data.oem.status.toLowerCase()})`}>
                    <OemBadge oem={oems.find((x) => x.id === data.oem.id) ?? data.oem} />
                  </span>
                  <StageStatusChip status={survey?.status ?? null} />
                  <StageStatusChip status={kit?.status ?? null} />
                  {b.status === 'CANCELLED' && (
                    <StatusChip tone="danger" icon="cancel">
                      Cancelled
                    </StatusChip>
                  )}
                  <StatusChip tone="muted">{b.source === 'API' ? `VIA API${b.apiClient ? ` • ${b.apiClient}` : ''}` : 'MANUAL'}</StatusChip>
                  {commissioning?.current?.status === 'COMPLETED' && !commissioning.refundedAfterCommissioning && (
                    <StatusChip tone="success" icon="ev_station">
                      Commissioned
                    </StatusChip>
                  )}
                  {commissioning?.refundedAfterCommissioning && (
                    <StatusChip tone="danger" icon="warning" title="A commissioning is COMPLETED but the Installation Kit stage is no longer paid">
                      Refunded after commissioning
                    </StatusChip>
                  )}
                  {!b.detailsComplete && (
                    <StatusChip tone="warning" icon="edit_note">
                      Details incomplete
                    </StatusChip>
                  )}
                </div>
                <span className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
                  {[b.customerName, dealer.name].filter(Boolean).join(' • ')}
                </span>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-space-sm">
            <MetaTile icon="person" iconClass="text-primary" label="CUSTOMER" title={b.customerName} sub={(b as { piiHidden?: boolean }).piiHidden ? 'Contact details hidden for your account' : [b.phone ? `+91 ${b.phone}` : null, b.email].filter(Boolean).join(' • ') || null} />
            <MetaTile icon="directions_car" iconClass="text-secondary" label="VEHICLE" title={b.carModel} sub={[b.address, b.city, b.state, b.pincode].filter(Boolean).join(', ')} />
            <MetaTile icon="ev_station" iconClass="text-primary" label="CHARGER SKU" title={b.chargerSku.modelCode} sub={`${b.chargerSku.modelName}${b.chargerSku.active ? '' : ' • inactive'}`} />
            <MetaTile icon="storefront" iconClass="text-bb-mint" label="DEALER" title={dealer.name} sub={`${dealer.dealerCode}${dealer.gstin ? ` • GSTIN ${dealer.gstin}` : ''}`} />
            <MetaTile icon="calendar_clock" iconClass="text-tertiary" label="CREATED" title={formatDate(b.createdAt)} sub={b.createdBy ? `by ${b.createdBy}` : null} />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-space-sm">
            <MetaTile icon="tag" iconClass="text-primary" label="CASE ID" title={b.caseId ?? null} sub={b.apiClient ? `from ${b.apiClient}` : null} />
            <MetaTile icon="local_shipping" iconClass="text-secondary" label="EXPECTED DELIVERY" title={b.expectedDeliveryDate ? formatDate(b.expectedDeliveryDate) : null} />
            <MetaTile
              icon={b.siteReadiness?.status === 'OK' ? 'task_alt' : b.siteReadiness?.status === 'NG' ? 'report' : 'pending'}
              iconClass={b.siteReadiness?.status === 'OK' ? 'text-bb-status-available' : b.siteReadiness?.status === 'NG' ? 'text-error' : 'text-outline'}
              label="SITE READINESS"
              title={b.siteReadiness ? `${b.siteReadiness.status === 'OK' ? 'OK, ready' : 'NG, not ready'}${b.siteReadiness.at ? ` • ${formatDateTime(b.siteReadiness.at)}` : ''}` : null}
              sub={b.siteReadiness?.comments ?? null}
            />
          </div>
          {b.status === 'CANCELLED' && (
            <div role="status" className="p-space-sm rounded-lg bg-bb-status-faulted/10 flex items-start gap-space-sm">
              <Icon name="cancel" className="text-error text-base mt-0.5" />
              <p className="font-body-sm text-body-sm text-on-surface">
                Cancelled{b.cancelledBy ? ` by ${b.cancelledBy}` : ''}
                {b.cancelledAt ? ` on ${formatDateTime(b.cancelledAt)}` : ''}
                {b.cancelReason ? `: ${b.cancelReason}` : ''}. No new payment requests; open links were cancelled and paid stages got refund requests for approval.
              </p>
            </div>
          )}
          {!b.detailsComplete && canEdit && (
            <div className="p-space-sm rounded-lg bg-bb-status-preparing/10 flex flex-wrap items-center justify-between gap-space-sm">
              <span className="font-body-sm text-body-sm text-on-surface flex items-center gap-2">
                <Icon name="info" className="text-bb-status-preparing text-base" />
                Customer or site details are missing. Payments and invoices still work (the invoice is billed to the dealer).
              </span>
              <Link to={`/bookings/${encodeURIComponent(b.publicId)}/edit`}>
                <Button size="sm" variant="soft" icon="add">
                  Add details
                </Button>
              </Link>
            </div>
          )}
          {b.remarks && (
            <div className="p-space-sm rounded-lg bg-surface-container-lowest flex items-start gap-space-sm">
              <Icon name="notes" className="text-secondary text-base mt-0.5" />
              <p className="font-body-sm text-body-sm text-on-surface">{b.remarks}</p>
            </div>
          )}
        </div>
      </Card>

      {toast && (
        <div role="status" className="rounded-lg bg-bb-status-available/15 text-bb-status-available px-space-md py-2 font-body-sm text-body-sm flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Icon name="check_circle" className="text-base" />
            {toast}
          </span>
          <button aria-label="Dismiss" onClick={() => setToast(null)}>
            <Icon name="close" className="text-base" />
          </button>
        </div>
      )}

      {/* Stage cards */}
      <ChargerCard sku={b.chargerSku} warranty={data.warranty} trackerLink={`/warranty?q=${encodeURIComponent(b.oemBookingId)}`} bookingLink={(p) => `/bookings/${p}`} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-lg items-stretch">
        {stages.map((s) => (
          <StageCard
            key={s.id}
            stage={s}
            canWrite={canAct}
            kitPaid={!!kit?.paidAt}
            onSend={() => setSendStage(s.stage)}
            onChanged={(msg) => {
              setToast(msg);
              load();
            }}
          />
        ))}
      </div>

      <CommissioningPanel
        data={commissioning}
        canRelease={canEdit}
        onChanged={(msg) => {
          setToast(msg);
          load();
        }}
      />

      {/* Timeline */}
      <Card className="p-space-lg flex flex-col gap-space-md">
        <div className="flex flex-wrap items-center justify-between gap-space-md">
          <div className="flex items-center gap-space-md">
            <div className="w-1.5 h-6 rounded-full bg-primary" />
            <div className="flex flex-col">
              <h3 className="font-headline-md text-headline-md text-on-surface">Event Timeline</h3>
              <span className="font-data-mono text-data-mono text-on-surface-variant">Newest first • from the audit log and payment requests</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 p-1 rounded-lg bg-surface-container-lowest" role="tablist">
            {(
              [
                ['all', `All (${data.timeline.length})`],
                ['payment', `Payments (${count('payment')})`],
                ['audit', `Audit (${count('audit')})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={filter === k}
                onClick={() => setFilter(k)}
                className={`px-3 py-1 rounded-md font-label-ui text-label-ui transition-colors ${
                  filter === k ? 'bg-primary-container text-on-primary-container' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <Timeline events={events} />
      </Card>

      {sendStage && (
        <SendRequestPanel
          detail={data}
          initialStage={sendStage}
          onClose={() => setSendStage(null)}
          onSent={(msg) => {
            setSendStage(null);
            setToast(msg);
            load();
          }}
        />
      )}
    </div>
  );
}
