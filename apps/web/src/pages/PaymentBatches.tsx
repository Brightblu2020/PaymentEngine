import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { SlideOver } from '../components/payments';
import { Card, EmptyState, PageHeader, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatINR } from '../lib/format';

type BatchStatus = 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED' | 'PARTIALLY_APPLIED';
type BatchRow = {
  id: string;
  publicId: string;
  status: BatchStatus;
  oemName: string;
  dealer: { id: string; name: string; dealerCode: string };
  createdBy: string;
  itemCount: number;
  totalPaise: number;
  excessPaise: number;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string;
};
type BatchDetail = Omit<BatchRow, 'createdBy' | 'razorpayPaymentId'> & {
  createdBy: { name: string; email: string };
  payment: { id: string; razorpayPaymentId: string; amountPaise: number; status: string; method: string | null } | null;
  excessRefunds: { id: string; amountPaise: number; status: string; reason: string }[];
  items: { id: string; status: 'PENDING' | 'APPLIED' | 'EXCESS' | 'RELEASED'; amountPaise: number; requestStatus: string; booking: { id: string; publicId: string; oemBookingId: string }; stage: 'SURVEY' | 'INSTALLATION_KIT'; invoice: { id: string; invoiceNumber: string; status: string } | null }[];
};
const TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'muted'> = { CREATED: 'info', PAID: 'success', PARTIALLY_APPLIED: 'warning', EXPIRED: 'muted', FAILED: 'danger', APPLIED: 'success', EXCESS: 'warning', RELEASED: 'muted', PENDING: 'info' };
const STAGE = { SURVEY: 'Survey', INSTALLATION_KIT: 'Installation Kit' } as const;

/** Payment batches (Admin, Manager, Accountant): dealer bulk payments with their items. OEM-scoped by the API. */
export function PaymentBatches() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<{ items: BatchRow[]; total: number; totalPages: number } | null>(null);
  const open = params.get('open');
  useEffect(() => {
    api<{ items: BatchRow[]; total: number; totalPages: number }>(`/payment-batches?${new URLSearchParams({ page: String(page), ...(status ? { status } : {}) })}`)
      .then(setList)
      .catch(() => setList({ items: [], total: 0, totalPages: 1 }));
  }, [status, page]);
  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title="Payment batches" subtitle="Dealer bulk payments: one Razorpay payment for several requests, one invoice and receipt per request." />
      <Card>
        <div className="p-space-md flex gap-space-sm">
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {(['CREATED', 'PAID', 'PARTIALLY_APPLIED', 'EXPIRED', 'FAILED'] as const).map((s) => (
              <option key={s} value={s}>{s.replace('_', ' ')}</option>
            ))}
          </Select>
        </div>
        <Table head={<><Th>Batch</Th><Th>Dealer</Th><Th>OEM</Th><Th align="right">Items</Th><Th align="right">Total</Th><Th align="right">Excess</Th><Th>Status</Th><Th>Created</Th></>} empty={list?.items.length === 0 && <EmptyState icon="stacks" title="No bulk payments yet" />}>
          {!list ? (
            <SkeletonRows cols={8} rows={4} />
          ) : (
            list.items.map((b) => (
              <Tr key={b.id}>
                <Td>
                  <button onClick={() => setParams({ open: b.publicId })} className="font-data-mono text-data-mono text-secondary hover:underline">{b.publicId}</button>
                  <div className="font-data-mono text-data-mono text-on-surface-variant">{b.razorpayPaymentId ?? b.razorpayOrderId ?? '—'}</div>
                </Td>
                <Td>{b.dealer.name}<div className="font-data-mono text-data-mono text-on-surface-variant">{b.dealer.dealerCode} • {b.createdBy}</div></Td>
                <Td>{b.oemName}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{b.itemCount}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{formatINR(b.totalPaise)}</Td>
                <Td align="right" className="font-data-mono text-data-mono">{b.excessPaise ? formatINR(b.excessPaise) : '—'}</Td>
                <Td><StatusChip tone={TONE[b.status] ?? 'muted'}>{b.status.replace('_', ' ')}</StatusChip></Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant">{formatDateTime(b.createdAt)}</Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="batches" onPage={setPage} />}
      </Card>
      {open && <BatchPanel id={open} onClose={() => setParams({})} />}
    </div>
  );
}

function BatchPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [b, setB] = useState<BatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<BatchDetail>(`/payment-batches/${encodeURIComponent(id)}`).then(setB).catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);
  return (
    <SlideOver title={b ? `Bulk payment ${b.publicId}` : 'Bulk payment'} badge={b?.status} subtitle={b ? `${b.dealer.name} • ${b.oemName} • by ${b.createdBy.name}` : undefined} onClose={onClose} footer={null}>
      {!b ? (
        <p className="font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading…'}</p>
      ) : (
        <div className="flex flex-col gap-space-md">
          <div className="grid grid-cols-2 gap-space-sm font-body-sm text-body-sm">
            <div><span className="font-label-caps text-label-caps text-on-surface-variant block">TOTAL</span>{formatINR(b.totalPaise)} ({b.itemCount} items)</div>
            <div><span className="font-label-caps text-label-caps text-on-surface-variant block">PAYMENT</span>{b.payment ? `${b.payment.razorpayPaymentId} • ${formatINR(b.payment.amountPaise)} • ${b.payment.method ?? ''}` : '—'}</div>
            <div><span className="font-label-caps text-label-caps text-on-surface-variant block">ORDER</span><span className="font-data-mono">{b.razorpayOrderId ?? '—'}</span></div>
            <div><span className="font-label-caps text-label-caps text-on-surface-variant block">{b.paidAt ? 'PAID' : 'EXPIRES'}</span>{formatDateTime(b.paidAt ?? b.expiresAt)}</div>
          </div>
          {b.excessPaise > 0 && (
            <div className="rounded-lg bg-bb-status-preparing/15 px-space-md py-2 font-body-sm text-body-sm text-on-surface">
              Excess {formatINR(b.excessPaise)}: some items were already paid another way. Refund:{' '}
              {b.excessRefunds.map((r) => `${formatINR(r.amountPaise)} ${r.status.toLowerCase()}`).join(', ') || 'not raised'} (see Refunds).
            </div>
          )}
          <ul className="flex flex-col gap-1">
            {b.items.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-space-sm bg-surface-container rounded-lg px-space-md py-2 font-body-sm text-body-sm">
                <span>
                  <Link to={`/bookings/${i.booking.publicId}`} className="font-data-mono text-data-mono text-secondary hover:underline">{i.booking.oemBookingId}</Link> • {STAGE[i.stage]} • {formatINR(i.amountPaise)}
                  {i.invoice && <span className="text-on-surface-variant"> • {i.invoice.invoiceNumber}</span>}
                </span>
                <StatusChip tone={TONE[i.status] ?? 'muted'}>{i.status}</StatusChip>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SlideOver>
  );
}
