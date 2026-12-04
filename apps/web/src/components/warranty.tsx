import { Link } from 'react-router-dom';
import { formatDate } from '../lib/format';
import { Icon, StatusChip, cx, type ChipTone } from './ui';

/* Step 7b: warranty pieces shared by the Warranty Tracker, Booking Detail and the dealer portal. */

export type WStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'NOT_STARTED';
export const W_STATUS: Record<WStatus, { label: string; tone: ChipTone; icon: string }> = {
  ACTIVE: { label: 'Active', tone: 'success', icon: 'verified' },
  EXPIRING_SOON: { label: 'Expiring soon', tone: 'warning', icon: 'schedule' },
  EXPIRED: { label: 'Expired', tone: 'danger', icon: 'event_busy' },
  NOT_STARTED: { label: 'Not started', tone: 'muted', icon: 'hourglass_empty' },
};

export const WarrantyChip = ({ status }: { status: WStatus }) => <StatusChip tone={W_STATUS[status].tone} icon={W_STATUS[status].icon}>{W_STATUS[status].label}</StatusChip>;

type State = { status: WStatus; daysLeft: number | null; expiredDaysAgo: number | null; used: number | null };

/** "N days" (or "Expired N days ago") with a bar of the warranty used. */
export function DaysLeft({ r }: { r: State }) {
  if (r.status === 'NOT_STARTED') return <span className="text-outline">Commissioning pending</span>;
  const pct = Math.round((r.used ?? 0) * 100);
  const bar = r.status === 'EXPIRED' ? 'bg-bb-status-faulted' : r.status === 'EXPIRING_SOON' ? 'bg-bb-status-preparing' : 'bg-bb-status-available';
  return (
    <div className="flex flex-col gap-1 min-w-[7rem]">
      <span className={cx('font-data-mono text-data-mono', r.status === 'EXPIRED' && 'text-bb-status-faulted')}>
        {r.status === 'EXPIRED' ? `Expired ${r.expiredDaysAgo} day${r.expiredDaysAgo === 1 ? '' : 's'} ago` : `${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`}
      </span>
      <div className="h-1.5 w-full rounded-full bg-surface-container-highest" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% of the warranty used`}>
        <div className={cx('h-1.5 rounded-full', bar)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export type DuplicateCharger = { bookings: { oemBookingId: string; publicId: string }[]; hidden: number } | null;

/** "Also on booking X" warning for a charger ID used on another booking (never a block). */
export function DuplicateChargerNote({ d, linkTo }: { d: DuplicateCharger; linkTo?: (publicId: string) => string }) {
  if (!d || (d.bookings.length === 0 && d.hidden === 0)) return null;
  return (
    <p role="status" className="rounded-lg bg-bb-status-preparing/10 p-space-sm font-body-sm text-body-sm text-on-surface flex flex-wrap items-center gap-1">
      <Icon name="warning" className="text-base text-bb-status-preparing" />
      This charger ID is also on
      {d.bookings.map((b, i) => (
        <span key={b.publicId}>
          {linkTo ? <Link to={linkTo(b.publicId)} className="text-secondary hover:underline">{b.oemBookingId}</Link> : b.oemBookingId}
          {i < d.bookings.length - 1 ? ',' : ''}
        </span>
      ))}
      {d.hidden > 0 && <span>{d.bookings.length ? ' and ' : ''}{d.hidden} booking{d.hidden === 1 ? '' : 's'} outside your access</span>}
      . Check that the right charger was recorded.
    </p>
  );
}

export type BookingWarranty = State & {
  chargerId: string | null;
  serialNumber: string | null;
  source: 'COMMISSIONING' | 'MANUAL' | null;
  commissionedOn: string | null;
  startDate: string | null;
  endDate: string | null;
  warrantyDays: number | null;
  duplicateCharger: DuplicateCharger;
};

/** Booking Detail: the commissioned charger ID and the warranty in one block. */
export function CommissionedWarranty({ w, trackerLink, bookingLink }: { w: BookingWarranty; trackerLink?: string; bookingLink?: (publicId: string) => string }) {
  const item = (label: string, value: React.ReactNode, mono = true) => (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <span className={cx(mono ? 'font-data-mono text-data-mono' : 'font-body-sm text-body-sm', 'text-on-surface break-words')}>{value}</span>
    </div>
  );
  return (
    <div className="bg-surface-container-lowest rounded-lg p-space-sm flex flex-col gap-space-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-label-ui text-label-ui text-on-surface flex items-center gap-2">
          <Icon name="verified" className="text-base text-secondary" />
          Commissioned charger and warranty
        </span>
        <span className="flex items-center gap-2">
          <WarrantyChip status={w.status} />
          {trackerLink && (
            <Link to={trackerLink} className="font-label-ui text-label-ui text-secondary hover:underline">
              Warranty Tracker
            </Link>
          )}
        </span>
      </div>
      {w.status === 'NOT_STARTED' ? (
        <span className="font-body-sm text-body-sm text-on-surface-variant">Not commissioned yet. The charger ID and warranty appear here once the commissioning report is done.</span>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-space-md">
            {item('CHARGER ID', w.chargerId ?? '—')}
            {item('SERIAL NUMBER', w.serialNumber ?? '—')}
            {item('COMMISSIONED ON', `${formatDate(w.commissionedOn)}${w.source === 'MANUAL' ? ' (manual)' : ''}`)}
            {item('WARRANTY', `${formatDate(w.startDate)} – ${formatDate(w.endDate)}`)}
            {item('WARRANTY DAYS', String(w.warrantyDays ?? '—'))}
            {item('DAYS LEFT', <DaysLeft r={w} />, false)}
          </div>
          <DuplicateChargerNote d={w.duplicateCharger} linkTo={bookingLink} />
        </>
      )}
    </div>
  );
}
