import { useState } from 'react';
import { api, ApiError, type CommissioningCheck, type CommissioningStatus, type CommissioningView } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { Button, Card, CardHeader, Icon, StatusChip, type ChipTone } from './ui';

const STATUS_TONE: Record<CommissioningStatus, ChipTone> = { DRAFT: 'info', SUBMITTED: 'primary', COMPLETED: 'success', FAILED: 'danger', CANCELLED: 'muted' };
const PHOTO_LABEL: Record<string, string> = { EARTHING_PIT: 'Earthing pit', INPUT_TERMINAL: 'Input terminal', SERIAL_PLATE: 'Serial plate', CHARGER_FRONT: 'Charger front', OTHER: 'Other' };

const CHECK_TONE: Record<CommissioningCheck['result'], { tone: ChipTone; icon: string; text: string }> = {
  PASS: { tone: 'success', icon: 'check', text: 'PASS' },
  WARNING: { tone: 'warning', icon: 'warning', text: 'WARNING' },
  NOT_MET: { tone: 'danger', icon: 'close', text: 'NOT MET' },
  INFO: { tone: 'muted', icon: 'info', text: 'INFO' },
};

export const CommissioningStatusChip = ({ status }: { status: CommissioningStatus }) => <StatusChip tone={STATUS_TONE[status]}>{status}</StatusChip>;

function Field({ label, value, mono }: { label: string; value: string | number | null | undefined; mono?: boolean }) {
  const empty = value == null || value === '';
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <span className={`${mono ? 'font-data-mono text-data-mono' : 'font-label-ui text-label-ui'} truncate ${empty ? 'text-outline' : 'text-on-surface'}`} title={empty ? undefined : String(value)}>
        {empty ? '—' : value}
      </span>
    </div>
  );
}

/** "• 1 NOT MET • 2 WARNINGS", or "• ALL PASS". */
function checkSummary(items: CommissioningCheck[]) {
  const notMet = items.filter((i) => i.result === 'NOT_MET').length;
  const warnings = items.filter((i) => i.result === 'WARNING').length;
  const parts = [notMet ? `${notMet} NOT MET` : null, warnings ? `${warnings} WARNING${warnings > 1 ? 'S' : ''}` : null].filter(Boolean);
  return parts.length ? `• ${parts.join(' • ')}` : '• ALL PASS';
}

const phaseValues = (arr: (number | null)[], unit: string, three: boolean) =>
  (three ? arr : arr.slice(0, 1)).map((v, i) => `L${i + 1} ${v ?? '—'} ${unit}`).join(' • ');

/** Read-only commissioning panel on the booking detail page (data from the Jolt Install Partner app). */
export function CommissioningPanel({ data, canRelease, onChanged }: { data: CommissioningView | null; canRelease: boolean; onChanged: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = data?.current ?? null;

  const release = async () => {
    if (!c || !window.confirm('Release this draft? The engineer’s unsent work is cancelled and another device can start.')) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/commissionings/${c.id}/release`, { method: 'POST', body: JSON.stringify({ reason: 'Released from booking detail' }) });
      onChanged('Draft released. Another engineer can start commissioning now.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not release the draft');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Commissioning"
        subtitle={c ? `${c.reportNumber ?? 'No report yet'} • via Jolt Install Partner app` : 'Charger commissioning from the engineer app'}
        accent="cyan"
        badge={c && <CommissioningStatusChip status={c.status} />}
        aside={
          c && (
            <div className="flex items-center gap-space-xs">
              {c.status === 'DRAFT' && canRelease && (
                <Button size="sm" icon="lock_open" onClick={release} disabled={busy}>
                  Release draft
                </Button>
              )}
              {c.hasReport && (
                <a href={`/api/v1/commissionings/${c.id}/report.pdf`}>
                  <Button size="sm" variant="soft" icon="download">
                    Report PDF
                  </Button>
                </a>
              )}
            </div>
          )
        }
      />
      <div className="px-space-md pb-space-md flex flex-col gap-space-md">
        {!data ? (
          <span className="font-data-mono text-data-mono text-on-surface-variant">Loading…</span>
        ) : !c ? (
          <span className="font-body-sm text-body-sm text-on-surface-variant">Not commissioned yet.</span>
        ) : (
          <>
            {error && <div className="rounded-lg bg-bb-status-faulted/15 text-bb-status-faulted px-space-md py-2 font-body-sm text-body-sm">{error}</div>}
            {data.refundedAfterCommissioning && (
              <div className="rounded-lg bg-bb-status-preparing/10 p-space-sm font-body-sm text-body-sm text-on-surface flex items-center gap-2">
                <Icon name="warning" className="text-bb-status-preparing text-base" />
                The charger was commissioned, but the Installation Kit is no longer paid (refund after commissioning).
              </div>
            )}
            {c.failureReason && (
              <div className="font-body-sm text-body-sm text-bb-status-faulted flex items-center gap-2">
                <Icon name="error" className="text-base" />
                Failure reason: {c.failureReason}
              </div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-space-sm">
              <Field label="ENGINEER" value={`${c.engineerName} • ${c.engineerMobile}`} />
              <Field label="COMPANY" value={c.engineerCompany} />
              <Field label="EMPLOYEE ID" value={c.engineerEmployeeId} mono />
              <Field label="DEVICE" value={c.deviceId} mono />
              <Field label="STARTED" value={formatDateTime(c.startedAt)} />
              <Field label="SUBMITTED" value={formatDateTime(c.submittedAt)} />
              <Field label="COMPLETED" value={formatDateTime(c.completedAt)} />
              <Field label="CHARGER ID" value={c.chargerId} mono />
              <Field label="SERIAL" value={c.chargerSerial ? `${c.chargerSerial}${c.serialSource ? ` (${c.serialSource})` : ''}` : null} mono />
              <Field label="MODEL / PHASE" value={[c.model, c.phase].filter(Boolean).join(' • ')} />
              <Field label="SKU" value={c.sku} mono />
              <Field label="FIRMWARE" value={[c.firmwareVersion, c.chargeBoxFirmware].filter(Boolean).join(' • ')} mono />
              <Field label="VOLTAGE" value={phaseValues(c.readings.voltage, 'V', c.phase === 'THREE')} mono />
              <Field label="CURRENT" value={phaseValues(c.readings.current, 'A', c.phase === 'THREE')} mono />
              <Field label="N-E VOLTAGE" value={c.readings.neVoltage != null ? `${c.readings.neVoltage} V` : null} mono />
              <Field label="STATE / ERROR" value={[c.readings.chargerState, c.readings.errorCode].filter(Boolean).join(' • ')} />
              <Field label="WI-FI" value={c.readings.wifiEnabled == null ? null : c.readings.wifiEnabled ? `On${c.readings.wifiSsid ? ` (${c.readings.wifiSsid})` : ''}` : 'Off'} />
              <Field label="WARRANTY START" value={c.warrantyStartDate ? formatDate(`${c.warrantyStartDate}T12:00:00+05:30`) : null} />
            </div>

            {c.customerEntered && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-label-caps text-label-caps text-on-surface-variant">CUSTOMER DETAILS</span>
                  <StatusChip tone="info" icon="edit">ENTERED BY ENGINEER</StatusChip>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-space-sm">
                  <Field label="NAME" value={c.customerEntered.name} />
                  <div className="col-span-2 md:col-span-3">
                    <Field label="ADDRESS" value={[c.customerEntered.address, c.customerEntered.city, [c.customerEntered.state, c.customerEntered.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ')} />
                  </div>
                </div>
                <span className="font-body-sm text-body-sm text-on-surface-variant">Used on the report only where the booking has no value. The booking itself is not changed.</span>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label-caps text-label-caps text-on-surface-variant">SITE LOCATION</span>
                {c.siteLocation?.lowAccuracy && <StatusChip tone="warning" icon="warning">LOW ACCURACY</StatusChip>}
              </div>
              {!c.siteLocation ? (
                <span className="font-body-sm text-body-sm text-on-surface-variant">Site location was not captured.</span>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-space-sm">
                  <div className="col-span-2">
                    <Field label="ADDRESS" value={c.siteLocation.address ?? 'Address unavailable'} />
                  </div>
                  <Field label="LAT / LONG" value={c.siteLocation.lat != null && c.siteLocation.lng != null ? `${c.siteLocation.lat.toFixed(6)}, ${c.siteLocation.lng.toFixed(6)}` : c.siteLocation.piiHidden ? '••• hidden •••' : null} mono />
                  <Field label="ACCURACY" value={c.siteLocation.accuracyM != null ? `±${Math.round(c.siteLocation.accuracyM)} m` : null} mono />
                  <Field label="CAPTURED" value={c.siteLocation.capturedAt ? formatDateTime(c.siteLocation.capturedAt) : null} />
                  {c.siteLocation.mapsUrl && (
                    <a href={c.siteLocation.mapsUrl} target="_blank" rel="noreferrer" className="self-end font-label-ui text-label-ui text-bb-blue-bright hover:underline flex items-center gap-1">
                      <Icon name="map" className="text-base" />
                      Open in Google Maps
                    </a>
                  )}
                </div>
              )}
            </div>

            {c.checks && (
              <div className="flex flex-col gap-1.5">
                <span className="font-label-caps text-label-caps text-on-surface-variant">CHECKS {checkSummary(c.checks.items)}</span>
                <ul className="flex flex-col gap-1">
                  {c.checks.items.map((it) => (
                    <li
                      key={it.key}
                      className={`flex flex-wrap items-center gap-2 rounded-md px-space-sm py-1 font-body-sm text-body-sm ${it.result === 'WARNING' ? 'bg-bb-status-preparing/10 text-on-surface' : it.result === 'NOT_MET' ? 'bg-bb-status-faulted/10 text-on-surface' : 'text-on-surface-variant'}`}
                    >
                      <StatusChip tone={(CHECK_TONE[it.result] ?? CHECK_TONE.WARNING).tone} icon={(CHECK_TONE[it.result] ?? CHECK_TONE.WARNING).icon}>
                        {(CHECK_TONE[it.result] ?? CHECK_TONE.WARNING).text}
                      </StatusChip>
                      <span>{it.label}</span>
                      {it.value != null && <span className="font-data-mono text-data-mono">{it.value}</span>}
                      {it.detail && <span className="text-on-surface-variant">({it.detail})</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {c.photos.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="font-label-caps text-label-caps text-on-surface-variant">PHOTOS</span>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-space-sm">
                  {c.photos.map((p) => {
                    const src = `/api/v1/commissionings/${c.id}/photos/${p.id}`;
                    return (
                      <a key={p.id} href={src} target="_blank" rel="noreferrer" className="flex flex-col gap-1 group">
                        <img src={src} alt={PHOTO_LABEL[p.type] ?? p.type} loading="lazy" className="aspect-[4/3] w-full object-cover rounded-lg bg-surface-container group-hover:ring-2 ring-secondary" />
                        <span className="font-label-ui text-label-ui text-on-surface-variant">{PHOTO_LABEL[p.type] ?? p.type}</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            {data.history.length > 0 && (
              <span className="font-body-sm text-body-sm text-on-surface-variant">
                Earlier attempts: {data.history.map((h) => `${h.status}${h.failureReason ? ` (${h.failureReason})` : ''} by ${h.engineerName}, ${formatDate(h.createdAt)}`).join(' • ')}
              </span>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
