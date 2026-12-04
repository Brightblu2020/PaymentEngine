import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button, Card, CardHeader, DualKpiTile, Icon, StatusChip, Table, Td, Th, Tr, type ChipTone } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api, type Dashboard as DashboardData, type PaymentRow } from '../lib/api';
import { daysSince, formatCount, formatDate, formatDateTime, formatINR, initials } from '../lib/format';
import { useOem } from '../lib/oem';

function StageChip({ row }: { row: PaymentRow }) {
  if (row.stage === 'SURVEY') {
    return (
      <StatusChip tone={row.status === 'PAID' ? 'success' : 'warning'} icon="pin_drop">
        Stage 1: Survey
      </StatusChip>
    );
  }
  if (row.stageStatus === 'LOCKED') {
    return (
      <StatusChip tone="muted" icon="lock">
        Stage 2: Kit (Locked)
      </StatusChip>
    );
  }
  return (
    <StatusChip tone="primary" icon="electric_bolt">
      Stage 2: Kit
    </StatusChip>
  );
}

const paymentStatus: Record<PaymentRow['status'], { tone: ChipTone; icon: string; label: string }> = {
  PAID: { tone: 'success', icon: 'check_circle', label: 'Paid' },
  SENT: { tone: 'info', icon: 'schedule_send', label: 'Sent' },
  CREATED: { tone: 'muted', icon: 'draft', label: 'Created' },
  CANCELLED: { tone: 'danger', icon: 'cancel', label: 'Cancelled' },
  FAILED_QUOTE: { tone: 'danger', icon: 'error', label: 'Quote failed' },
  FAILED_LINK: { tone: 'danger', icon: 'link_off', label: 'Link failed' },
};


function PipelineBar({ p }: { p: DashboardData['pipeline'] }) {
  const total = p.kitLocked + p.kitUnlocked + p.kitPaid;
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  const unlockedPct = total ? (((p.kitUnlocked + p.kitPaid) / total) * 100).toFixed(1) : '0.0';
  const segments = [
    { n: p.kitUnlocked, cls: 'bg-bb-status-available', label: 'Survey paid & kit unlocked' },
    { n: p.kitPaid, cls: 'bg-bb-status-charging', label: 'Kit fully paid' },
    { n: p.kitLocked, cls: 'bg-bb-status-preparing', label: 'Awaiting survey payment' },
  ];
  return (
    <div className="mt-4 flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-on-surface-variant font-label-caps text-label-caps">
        <span>Active pipeline ({formatCount(total)} bookings)</span>
        <span className="text-secondary">Kit unlocked: {unlockedPct}%</span>
      </div>
      <div className="w-full h-2.5 bg-surface-container-highest rounded-full flex overflow-hidden">
        {segments.map((s) => (
          <div key={s.label} className={`${s.cls} h-full transition-[width] duration-700 ease-out`} style={{ width: `${pct(s.n)}%` }} title={`${s.n} ${s.label}`} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4 text-on-surface-variant font-data-mono text-data-mono mt-0.5">
        {segments.map((s) => (
          <span key={s.label} className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${s.cls}`} />
            {s.n} {s.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-bb-status-faulted" />
          {p.overdue} Unpaid &gt; 7 days
        </span>
      </div>
    </div>
  );
}

function CustomerCell({ r }: { r: PaymentRow }) {
  return (
    <div className="flex flex-col">
      <span className="font-medium text-on-surface">{r.customerName}</span>
      {r.carModel && <span className="font-data-mono text-data-mono text-bb-mint">{r.carModel}</span>}
    </div>
  );
}

function DealerCell({ r }: { r: PaymentRow }) {
  return (
    <div className="flex flex-col">
      <span className="font-label-ui text-label-ui text-on-surface">{r.dealerName}</span>
      <span className="font-data-mono text-data-mono text-on-surface-variant">
        {r.dealerCode}
        {r.city ? ` • ${r.city}` : ''}
      </span>
    </div>
  );
}

export function Dashboard() {
  const { selectedOem } = useOem();
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api<DashboardData>('/dashboard')
      .then(setData)
      .catch((e: Error) => setError(e.message));
  };
  useEffect(load, []);

  if (error) {
    return (
      <div className="p-space-lg">
        <Card className="p-space-lg flex items-center justify-between">
          <span className="text-error">Could not load the dashboard: {error}</span>
          <Button icon="refresh" onClick={load}>
            Retry
          </Button>
        </Card>
      </div>
    );
  }
  if (!data) {
    return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">Loading dashboard…</div>;
  }

  const { today: t, thisMonth: m, now: nw, pipeline } = data;
  // Tiles open the screens the user may see (Step 5i permissions).
  const ops = can('dealer_dues.view') && can('refunds.view');
  const mgr = can('reconciliation.view');
  const istDay = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const monthStart = `${istDay.slice(0, 8)}01`;
  const go = (href: string | null) => (href ? () => navigate(href) : undefined);

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      {/* Page header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-space-md">
        <div className="flex items-center gap-space-md">
          <div className="w-1.5 h-12 bg-bb-status-faulted rounded-full flex-shrink-0 shadow-glow-crimson" />
          <div className="flex flex-col">
            <h1 className="font-headline-md text-headline-md text-on-surface tracking-tight">BLUOps Payments Engine Overview</h1>
            <span className="font-label-caps text-label-caps text-secondary tracking-wider mt-0.5">
              {(selectedOem ? `${selectedOem.name} EV` : 'ALL OEMS').toUpperCase()} HOME-CHARGER COLLECTIONS • 2-STAGE PAYMENT WORKFLOW
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm">
          <div className="flex items-center gap-1.5 bg-surface-container-high px-3 py-1.5 rounded-lg text-on-surface">
            <Icon name="calendar_today" className="text-base text-secondary" />
            <span className="font-data-mono text-data-mono">{formatDate(data.generatedAt)}</span>
          </div>
          <Button icon="refresh" onClick={load}>
            Refresh
          </Button>
        </div>
      </div>

      {/* 2-stage rule callout */}
      <Card className="p-space-md relative">
        <div className="absolute -right-16 -top-16 w-64 h-64 bg-primary-container/10 rounded-full blur-3xl pointer-events-none" />
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-space-md relative">
          <div className="flex flex-col gap-1 max-w-xl">
            <div className="flex items-center gap-2">
              <Icon name="bolt" className="text-secondary text-base" />
              <span className="font-label-caps text-label-caps text-secondary-fixed uppercase tracking-wider">Two-stage payment rule</span>
            </div>
            <p className="font-body-md text-body-md text-on-surface">
              The customer must pay <strong className="text-bb-mint">Stage 1: Survey</strong> before{' '}
              <strong className="text-primary-fixed">Stage 2: Installation Kit</strong> is unlocked.
            </p>
          </div>
          <div className="flex items-center flex-1 max-w-2xl bg-surface-container-lowest/80 p-space-sm rounded-lg justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-bb-status-available/20 grid place-items-center text-bb-status-available font-label-ui text-label-ui">01</div>
              <div className="flex flex-col">
                <span className="font-label-caps text-label-caps text-bb-status-available">STAGE 1: SURVEY</span>
                <span className="font-data-mono text-data-mono text-on-surface">{formatCount(pipeline.surveyPaid)} paid</span>
              </div>
            </div>
            <Icon name="fast_forward" className="text-lg text-secondary animate-pulse" />
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-primary-container/20 grid place-items-center text-primary font-label-ui text-label-ui">02</div>
              <div className="flex flex-col">
                <span className="font-label-caps text-label-caps text-primary">STAGE 2: INSTALLATION KIT</span>
                <span className="font-data-mono text-data-mono text-on-surface">{formatCount(pipeline.kitLocked)} locked</span>
              </div>
            </div>
          </div>
        </div>
        <PipelineBar p={pipeline} />
      </Card>

      {/* KPI tiles: Today | This Month (IST), then point-in-time "Now" tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-space-sm">
        <DualKpiTile label="REQUESTS SENT" icon="outgoing_mail" today={{ value: <Num v={t.requestsSent.count} /> }} month={{ value: <Num v={m.requestsSent.count} /> }} onClick={go(ops ? '/dealer-dues' : null)} />
        <DualKpiTile
          label="PAYMENTS RECEIVED"
          icon="check_circle"
          tone="success"
          today={{ value: <Num v={t.paymentsReceived.count} />, sub: <Money v={t.paymentsReceived.amountPaise} /> }}
          month={{ value: <Num v={m.paymentsReceived.count} />, sub: <Money v={m.paymentsReceived.amountPaise} /> }}
          onClick={go(`/invoices?from=${istDay}&to=${istDay}`)}
        />
        <DualKpiTile
          label="COLLECTED (NET OF REFUNDS)"
          icon="payments"
          tone="info"
          today={{ value: <Money v={t.collected.amountPaise} /> }}
          month={{ value: <Money v={m.collected.amountPaise} /> }}
          onClick={go(`/reports?type=collections&from=${monthStart}&to=${istDay}`)}
        />
        <DualKpiTile
          label="REFUNDS PROCESSED"
          icon="replay"
          tone="tertiary"
          today={{ value: <Num v={t.refunds.count} />, sub: <Money v={t.refunds.amountPaise} /> }}
          month={{ value: <Num v={m.refunds.count} />, sub: <Money v={m.refunds.amountPaise} /> }}
          onClick={go(ops ? '/refunds?tab=closed' : `/reports?type=refunds&from=${monthStart}&to=${istDay}`)}
        />
        <DualKpiTile label="NEW BOOKINGS" icon="add_circle" tone="primary" today={{ value: <Num v={t.newBookings.count} /> }} month={{ value: <Num v={m.newBookings.count} /> }} onClick={go(ops ? `/bookings?from=${istDay}&to=${istDay}` : null)} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-space-sm">
        <DualKpiTile label="PENDING PAYMENTS" icon="pending" tone="warning" now={{ value: <Money v={nw.pending.amountPaise} />, sub: `${formatCount(nw.pending.count)} open requests` }} onClick={go(ops ? '/dealer-dues' : '/reports?type=dues')} />
        <DualKpiTile label="AWAITING PAYMENT > 7 DAYS" icon="timer_off" tone="danger" now={{ value: <Money v={nw.pendingOver7Days.amountPaise} />, sub: `${formatCount(nw.pendingOver7Days.count)} links / QRs` }} onClick={go(ops ? '/dealer-dues?ageing=8-15' : '/reports?type=pending')} />
        <DualKpiTile
          label="OPEN MISMATCHES"
          icon="error"
          tone="danger"
          now={{ value: <Num v={nw.openMismatches.count} />, sub: nw.bulkExcessNotRefunded?.count ? `Reconciliation • ${nw.bulkExcessNotRefunded.count} bulk excess to refund (${formatINR(nw.bulkExcessNotRefunded.amountPaise)})` : 'Reconciliation' }}
          onClick={go(mgr ? '/reconciliation' : null)}
        />
        <DualKpiTile
          label="REFUNDS AWAITING APPROVAL"
          icon="gavel"
          tone="warning"
          now={{ value: <Num v={nw.refundsAwaitingApproval.count} />, sub: <Money v={nw.refundsAwaitingApproval.amountPaise} /> }}
          onClick={go(ops ? '/refunds?tab=awaiting' : null)}
        />
      </div>

      {/* Follow-ups due today */}
      {ops && (
        <Card className="flex flex-col">
          <CardHeader title="Follow-ups due today" accent="cyan" subtitle="FROM “NEXT FOLLOW-UP” DATES (INCLUDING OVERDUE)" />
          {data.followUpsDue.length === 0 ? (
            <p className="px-space-md pb-space-md font-body-sm text-body-sm text-on-surface-variant">Nothing due today.</p>
          ) : (
            <ul className="divide-y divide-surface-container-high/60">
              {data.followUpsDue.map((f) => (
                <li key={f.id}>
                  <button onClick={() => navigate(`/dealer-dues/${f.dealerId}`)} className="w-full text-left px-space-md py-2.5 hover:bg-surface-container flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-col">
                      <span className="font-label-ui text-label-ui text-on-surface">
                        {f.dealerName}
                        {f.bookingId ? ` • ${f.bookingId}` : ''}
                      </span>
                      <span className="font-body-sm text-body-sm text-on-surface-variant">{f.note}</span>
                    </span>
                    <StatusChip tone={f.dueDate < istDay ? 'danger' : 'warning'}>{f.dueDate < istDay ? `Overdue since ${formatDate(f.dueDate)}` : 'Due today'}</StatusChip>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Pending follow-up */}
      <Card className="flex flex-col">
        <CardHeader
          title="Pending Follow-up"
          badge={<StatusChip tone="danger">UNPAID &gt; 7 DAYS</StatusChip>}
          aside={
            <span className="flex items-center gap-1 text-on-surface-variant font-data-mono text-data-mono">
              <Icon name="priority_high" className="text-sm text-bb-status-faulted" />
              {pipeline.overdue} requests need a follow-up
            </span>
          }
        />
        <Table
          head={
            <>
              <Th>Booking ID</Th>
              <Th>Dealer</Th>
              <Th>Customer &amp; Vehicle</Th>
              <Th>Stage</Th>
              <Th align="right">Amount</Th>
              <Th>Link Sent</Th>
              <Th>Ageing</Th>
              <Th>Sent By</Th>
            </>
          }
          empty={
            data.pendingFollowUps.length === 0 && (
              <p className="p-space-lg text-center text-on-surface-variant font-body-sm text-body-sm">No requests are unpaid for more than 7 days.</p>
            )
          }
        >
          {data.pendingFollowUps.map((r) => {
            const age = daysSince(r.lastSentAt);
            return (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono text-secondary-fixed font-semibold whitespace-nowrap">{r.bookingId}</Td>
                <Td>
                  <DealerCell r={r} />
                </Td>
                <Td>
                  <CustomerCell r={r} />
                </Td>
                <Td>
                  <StageChip row={r} />
                </Td>
                <Td align="right" className="font-data-mono text-data-mono font-semibold whitespace-nowrap">
                  {formatINR(r.amountPaise)}
                </Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{formatDate(r.lastSentAt)}</Td>
                <Td>
                  <StatusChip tone={age >= 10 ? 'danger' : 'warning'} icon={age >= 10 ? 'timer_off' : 'schedule'} shape="tag">
                    {age} days overdue
                  </StatusChip>
                </Td>
                <Td>
                  {r.createdBy && (
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-surface-container grid place-items-center font-label-caps text-[9px] text-primary">
                        {initials(r.createdBy)}
                      </span>
                      <span className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{r.createdBy}</span>
                    </span>
                  )}
                </Td>
              </Tr>
            );
          })}
        </Table>
      </Card>

      {/* Recent payments */}
      <Card className="flex flex-col">
        <CardHeader title="Recent Payments" subtitle="LATEST PAYMENT REQUESTS AND THEIR STATUS" accent="cyan" />
        <Table
          head={
            <>
              <Th>Booking ID</Th>
              {!selectedOem && <Th>OEM</Th>}
              <Th>Customer &amp; Dealer</Th>
              <Th>Stage</Th>
              <Th align="right">Amount</Th>
              <Th>Status</Th>
              <Th>Last Update (IST)</Th>
            </>
          }
          empty={
            data.recentPayments.length === 0 && (
              <p className="p-space-lg text-center text-on-surface-variant font-body-sm text-body-sm">No payment requests yet.</p>
            )
          }
        >
          {data.recentPayments.map((r) => {
            const s = paymentStatus[r.status];
            return (
              <Tr key={r.id}>
                <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{r.bookingId}</Td>
                {!selectedOem && <Td className="font-label-ui text-label-ui text-on-surface whitespace-nowrap">{r.oemName}</Td>}
                <Td>
                  <div className="flex flex-col">
                    <span className="font-medium text-on-surface">{r.customerName}</span>
                    <span className="font-data-mono text-data-mono text-on-surface-variant">{r.dealerName}</span>
                  </div>
                </Td>
                <Td>
                  <StageChip row={r} />
                </Td>
                <Td align="right" className="font-data-mono text-data-mono font-semibold whitespace-nowrap">
                  {formatINR(r.amountPaise)}
                </Td>
                <Td>
                  <StatusChip tone={s.tone} icon={s.icon}>
                    {s.label}
                  </StatusChip>
                </Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{formatDateTime(r.paidAt ?? r.lastSentAt)}</Td>
              </Tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}
