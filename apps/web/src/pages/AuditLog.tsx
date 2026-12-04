import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SlideOver } from '../components/payments';
import { Button, Card, EmptyState, Icon, Pagination, PageHeader, Select, SkeletonRows, StatusChip, Table, Td, Th, cx } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api } from '../lib/api';
import { formatDateTime, initials } from '../lib/format';

type Row = {
  id: string;
  actor: { id: string | null; name: string; email: string };
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
};
type Data = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: { total: number; last24h: number; users: number };
  facets: { actions: string[]; entityTypes: string[]; users: { id: string; name: string; email: string; role: string }[] };
  items: Row[];
};

const FILTERS = ['actorId', 'role', 'action', 'entityType', 'from', 'to', 'q'] as const;
const tone = (action: string) => (/FAILED|REJECT|CANCEL|MISMATCH|DUPLICATE/.test(action) ? 'text-bb-status-faulted' : /SETTINGS|REFUND|RECON/.test(action) ? 'text-bb-status-preparing' : 'text-secondary');
const show = (v: unknown) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Side-by-side before/after for every key that appears in either. */
function Diff({ row }: { row: Row }) {
  const keys = [...new Set([...Object.keys(row.before ?? {}), ...Object.keys(row.after ?? {})])];
  if (keys.length === 0) return <p className="font-body-sm text-body-sm text-on-surface-variant">No field changes recorded for this action.</p>;
  return (
    <table className="w-full text-left font-data-mono text-data-mono">
      <thead>
        <tr className="text-on-surface-variant font-label-caps text-label-caps">
          <th className="py-1 pr-2">FIELD</th>
          <th className="py-1 pr-2">BEFORE</th>
          <th className="py-1">AFTER</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => {
          const b = row.before?.[k];
          const a = row.after?.[k];
          const changed = JSON.stringify(b) !== JSON.stringify(a);
          return (
            <tr key={k} className="align-top border-t border-surface-container-high/50">
              <td className="py-1.5 pr-2 text-on-surface">{k}</td>
              <td className={cx('py-1.5 pr-2 break-all', changed && row.before ? 'text-error line-through' : 'text-on-surface-variant')}>{row.before ? show(b) : '—'}</td>
              <td className={cx('py-1.5 break-all', changed ? 'text-bb-status-available' : 'text-on-surface-variant')}>{show(a)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function AuditLog() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const qs = params.toString();
  const page = Number(params.get('page') ?? '1') || 1;

  useEffect(() => {
    api<Data>(`/audit-logs${qs ? `?${qs}` : ''}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [qs]);

  useEffect(() => {
    const t = setTimeout(() => (params.get('q') ?? '') !== search.trim() && set('q', search.trim()), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function set(k: string, v: string) {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    setParams(next);
  }

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Audit Log"
        subtitle="Every change in the system, newest first. Entries can only be added, never edited or deleted (enforced in the database)."
        actions={
          <StatusChip tone="success" icon="lock">
            APPEND-ONLY
          </StatusChip>
        }
      />

      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-sm">
          {[
            ['TOTAL AUDIT EVENTS', data.summary.total, 'border-bb-blue-bright'],
            ['LAST 24 HOURS', data.summary.last24h, 'border-secondary-container'],
            ['USERS', data.summary.users, 'border-bb-status-available'],
          ].map(([l, v, b]) => (
            <div key={l as string} className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${b}`}>
              <span className="font-label-caps text-label-caps text-on-surface-variant">{l}</span>
              <div className="font-headline-lg text-headline-lg font-bold text-on-surface">
                <Num v={v as number} />
              </div>
            </div>
          ))}
        </div>
      )}

      <Card className="p-space-md flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center gap-space-sm">
          <div className="relative flex-1 min-w-[220px]">
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
            <input
              aria-label="Search record ID or IP"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Record ID or IP address"
              className="w-full bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-4 py-2.5 rounded-lg outline-none placeholder:text-outline focus:shadow-focus-ring"
            />
          </div>
          <div className="flex items-center gap-1 bg-surface-container rounded-lg px-2 py-2 shadow-control">
            <Icon name="calendar_today" className="text-secondary text-base" />
            <input aria-label="From" type="date" value={params.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme" />
            <span className="text-outline">–</span>
            <input aria-label="To" type="date" value={params.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme" />
          </div>
          {FILTERS.some((k) => params.get(k)) && (
            <Button
              variant="ghost"
              icon="restart_alt"
              onClick={() => {
                setSearch('');
                setParams(new URLSearchParams());
              }}
            >
              Clear all
            </Button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-space-sm">
          <Select aria-label="User" value={params.get('actorId') ?? ''} onChange={(e) => set('actorId', e.target.value)}>
            <option value="">All users</option>
            <option value="system">System (automated)</option>
            {data?.facets.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Role" value={params.get('role') ?? ''} onChange={(e) => set('role', e.target.value)}>
            <option value="">All roles</option>
            {['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
          <Select aria-label="Action" value={params.get('action') ?? ''} onChange={(e) => set('action', e.target.value)}>
            <option value="">All actions</option>
            {data?.facets.actions.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </Select>
          <Select aria-label="Record type" value={params.get('entityType') ?? ''} onChange={(e) => set('entityType', e.target.value)}>
            <option value="">All record types</option>
            {data?.facets.entityTypes.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </div>
      </Card>

      <Card>
        {error ? (
          <EmptyState icon="error" title="Could not load the audit log">
            {error}
          </EmptyState>
        ) : (
          <Table
            head={
              <>
                <Th>Time (IST)</Th>
                <Th>User</Th>
                <Th>Role</Th>
                <Th>Action</Th>
                <Th>Record type</Th>
                <Th>Record ID</Th>
                <Th>IP</Th>
              </>
            }
            empty={data?.items.length === 0 && <EmptyState icon="manage_search" title="No entries match these filters" />}
          >
            {!data ? (
              <SkeletonRows cols={7} />
            ) : (
              data.items.map((r) => (
                <tr key={r.id} onClick={() => setOpen(r)} className="cursor-pointer hover:!bg-surface-container-high/60 transition-colors" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}>
                  <Td className="font-data-mono text-data-mono whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <span className="w-7 h-7 rounded-full bg-surface-container-high grid place-items-center font-label-caps text-[10px] text-primary">{r.actor.id ? initials(r.actor.name) : 'SY'}</span>
                      <div className="flex flex-col">
                        <span className="font-label-ui text-label-ui text-on-surface">{r.actor.name}</span>
                        <span className="font-data-mono text-data-mono text-outline">{r.actor.email}</span>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <StatusChip tone={r.actorRole ? 'primary' : 'muted'}>{r.actorRole ?? 'AUTOMATED'}</StatusChip>
                  </Td>
                  <Td className={cx('font-label-caps text-label-caps', tone(r.action))}>{r.action}</Td>
                  <Td className="font-data-mono text-data-mono text-on-surface-variant">{r.entityType}</Td>
                  <Td className="font-data-mono text-data-mono text-on-surface max-w-[180px] truncate" title={r.entityId ?? ''}>
                    {r.entityId ?? '—'}
                  </Td>
                  <Td className="font-data-mono text-data-mono text-outline">{r.ip ?? '—'}</Td>
                </tr>
              ))
            )}
          </Table>
        )}
        {data && data.total > 0 && (
          <Pagination
            page={page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={data.pageSize}
            noun="entries"
            onPage={(p) => {
              const next = new URLSearchParams(params);
              if (p > 1) next.set('page', String(p));
              else next.delete('page');
              setParams(next);
            }}
          />
        )}
      </Card>

      {open && (
        <SlideOver title="Audit entry" badge={open.action} subtitle={`${formatDateTime(open.createdAt)} IST • ${open.actor.name}${open.actorRole ? ` (${open.actorRole})` : ''}`} onClose={() => setOpen(null)} footer={<Button onClick={() => setOpen(null)}>Close</Button>}>
          <div className="grid grid-cols-2 gap-space-sm">
            {[
              ['RECORD TYPE', open.entityType],
              ['RECORD ID', open.entityId ?? '—'],
              ['IP ADDRESS', open.ip ?? '—'],
              ['ENTRY ID', open.id],
            ].map(([l, v]) => (
              <div key={l} className="bg-surface-container rounded-lg p-space-sm min-w-0">
                <span className="font-label-caps text-label-caps text-on-surface-variant">{l}</span>
                <div className="font-data-mono text-data-mono text-on-surface break-all">{v}</div>
              </div>
            ))}
          </div>
          <div className="bg-surface-container rounded-xl p-space-md">
            <span className="font-label-caps text-label-caps text-on-surface-variant block mb-space-sm">BEFORE / AFTER</span>
            <Diff row={open} />
          </div>
        </SlideOver>
      )}
    </div>
  );
}

