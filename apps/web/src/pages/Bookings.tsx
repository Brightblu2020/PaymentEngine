import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { StageStatusChip } from '../components/booking';
import { Button, Card, EmptyState, Icon, Pagination, PageHeader, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api, type BookingList, type DealerOption } from '../lib/api';
import { formatCount, formatDate, formatDateTime, formatINR } from '../lib/format';
import { KIT_STATUSES, STAGE_STATUS, SURVEY_STATUSES } from '../lib/status';
import { useOem } from '../lib/oem';
import { useAuth } from '../lib/auth';

const FILTER_KEYS = ['q', 'surveyStatus', 'kitStatus', 'dealerId', 'skuId', 'details', 'from', 'to'] as const;

function SummaryTile({ label, value, icon, bar, tone }: { label: string; value: number; icon: string; bar: string; tone: string }) {
  return (
    <div className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${bar} flex flex-col gap-1`}>
      <div className="flex items-center justify-between text-on-surface-variant">
        <span className="font-label-caps text-label-caps">{label}</span>
        <Icon name={icon} className={`text-base ${tone}`} />
      </div>
      <span className={`font-headline-lg text-headline-lg font-bold ${tone}`}><Num v={value} /></span>
    </div>
  );
}

export function Bookings() {
  const { selectedOem, selected } = useOem();
  const { can } = useAuth();
  const canCreate = can('bookings.create');
  const showOem = !selected;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [data, setData] = useState<BookingList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dealers, setDealers] = useState<DealerOption[]>([]);
  const [skus, setSkus] = useState<{ id: string; skuCode: string; modelName: string }[]>([]);
  const [search, setSearch] = useState(params.get('q') ?? '');

  const page = Number(params.get('page') ?? '1') || 1;
  const queryString = params.toString();

  useEffect(() => {
    api<{ items: DealerOption[] }>('/dealers')
      .then((r) => setDealers(r.items))
      .catch(() => setDealers([]));
    api<{ items: { id: string; skuCode: string; modelName: string }[] }>('/charger-skus')
      .then((r) => setSkus(r.items))
      .catch(() => setSkus([]));
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api<BookingList>(`/bookings${queryString ? `?${queryString}` : ''}`)
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [queryString]);

  // Debounce the search box into the URL.
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) setFilter('q', search.trim());
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('page');
    setParams(next);
  }

  const setPage = (p: number) => {
    const next = new URLSearchParams(params);
    if (p > 1) next.set('page', String(p));
    else next.delete('page');
    setParams(next);
  };

  const hasFilters = FILTER_KEYS.some((k) => params.get(k));
  const s = data?.summary;

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title={
          <span className="flex items-center gap-space-sm flex-wrap">
            {selectedOem ? `${selectedOem.name} bookings` : 'EV bookings'}
            {s && (
              <span className="font-label-caps text-label-caps bg-primary-container/30 text-primary-fixed px-2 py-0.5 rounded-full">
                {formatCount(s.totalBookings)} RECORDS
              </span>
            )}
          </span>
        }
        subtitle={`Two-stage payment pipeline for dealership bookings${selectedOem ? ` (${selectedOem.name})` : ' across all OEMs'}.`}
        actions={
          canCreate ? (
            <Link to="/bookings/new">
              <Button variant="primary" icon="add">
                New booking
              </Button>
            </Link>
          ) : undefined
        }
      />

      {s && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-space-sm">
          <SummaryTile label="TOTAL BOOKINGS" value={s.totalBookings} icon="inventory_2" bar="border-bb-blue-bright" tone="text-on-surface" />
          <SummaryTile label="SURVEY UNPAID" value={s.surveyPending} icon="pin_drop" bar="border-bb-status-preparing" tone="text-bb-status-preparing" />
          <SummaryTile label="KIT LOCKED" value={s.kitLocked} icon="lock" bar="border-bb-status-offline" tone="text-on-surface" />
          <SummaryTile label="KIT PAYMENT PENDING" value={s.kitPaymentPending} icon="pending_actions" bar="border-bb-status-faulted" tone="text-tertiary" />
          <SummaryTile label="READY FOR INSTALLATION" value={s.readyForInstallation} icon="bolt" bar="border-bb-status-available" tone="text-bb-status-available" />
        </div>
      )}

      {/* Filters */}
      <Card className="p-space-md flex flex-col gap-space-sm overflow-visible">
        <div className="flex flex-wrap items-center gap-space-sm">
          <div className="relative flex-1 min-w-[240px]">
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
            <input
              aria-label="Search bookings"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search booking ID, customer name, phone or dealer…"
              className="w-full bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-4 py-2.5 rounded-lg outline-none placeholder:text-outline focus:bg-surface-container-high focus:shadow-focus-ring"
            />
          </div>
          <div className="flex items-center gap-1.5 bg-surface-container rounded-lg px-2 py-1 shadow-control">
            <Icon name="calendar_today" className="text-secondary text-base" />
            <label className="sr-only" htmlFor="from">
              Created from
            </label>
            <input
              id="from"
              type="date"
              value={params.get('from') ?? ''}
              onChange={(e) => setFilter('from', e.target.value)}
              className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme"
            />
            <span className="text-outline">–</span>
            <label className="sr-only" htmlFor="to">
              Created to
            </label>
            <input
              id="to"
              type="date"
              value={params.get('to') ?? ''}
              onChange={(e) => setFilter('to', e.target.value)}
              className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-space-sm items-end">
          <Select aria-label="Survey status" icon="pin_drop" value={params.get('surveyStatus') ?? ''} onChange={(e) => setFilter('surveyStatus', e.target.value)}>
            <option value="">All survey statuses</option>
            {SURVEY_STATUSES.map((v) => (
              <option key={v} value={v}>
                {STAGE_STATUS[v].label}
              </option>
            ))}
          </Select>
          <Select aria-label="Kit status" icon="ev_station" value={params.get('kitStatus') ?? ''} onChange={(e) => setFilter('kitStatus', e.target.value)}>
            <option value="">All kit statuses</option>
            {KIT_STATUSES.map((v) => (
              <option key={v} value={v}>
                {STAGE_STATUS[v].label}
              </option>
            ))}
          </Select>
          <Select aria-label="Dealer" icon="storefront" value={params.get('dealerId') ?? ''} onChange={(e) => setFilter('dealerId', e.target.value)}>
            <option value="">All dealers ({dealers.length})</option>
            {dealers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Charger SKU" icon="ev_station" value={params.get('skuId') ?? ''} onChange={(e) => setFilter('skuId', e.target.value)}>
            <option value="">All charger SKUs</option>
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.skuCode} – {s.modelName}
              </option>
            ))}
          </Select>
          <Select aria-label="Details" icon="edit_note" value={params.get('details') ?? ''} onChange={(e) => setFilter('details', e.target.value)}>
            <option value="">Details: All</option>
            <option value="complete">Details: Complete</option>
            <option value="incomplete">Details: Incomplete</option>
          </Select>
          <Button
            variant="ghost"
            icon="restart_alt"
            disabled={!hasFilters}
            onClick={() => {
              setSearch('');
              setParams(new URLSearchParams());
            }}
          >
            Reset filters
          </Button>
        </div>
      </Card>

      {/* Table */}
      <Card className="flex flex-col">
        {error ? (
          <EmptyState icon="error" title="Could not load bookings">
            {error}
          </EmptyState>
        ) : (
          <Table
            head={
              <>
                <Th>Booking ID</Th>
                {showOem && <Th>OEM</Th>}
                <Th>Customer &amp; Vehicle</Th>
                <Th>Dealer</Th>
                <Th>Charger SKU</Th>
                <Th>Survey status</Th>
                <Th>Kit status</Th>
                <Th>Last update</Th>
                <Th align="right">
                  <span className="sr-only">Open</span>
                </Th>
              </>
            }
            empty={
              !loading &&
              data?.items.length === 0 && (
                <EmptyState icon="search_off" title={hasFilters ? 'No bookings match these filters' : 'No bookings yet'}>
                  {hasFilters ? 'Try a different search or reset the filters.' : 'Create the first booking to get started.'}
                </EmptyState>
              )
            }
          >
            {loading && !data ? (
              <SkeletonRows cols={8} />
            ) : (
              data?.items.map((b) => (
                <Tr key={b.id}>
                  <Td className="whitespace-nowrap">
                    <Link to={`/bookings/${encodeURIComponent(b.publicId)}`} className="font-data-mono text-data-mono font-semibold text-bb-blue-bright hover:underline">
                      {b.oemBookingId}
                    </Link>
                    {b.caseId && <div className="font-data-mono text-data-mono text-on-surface-variant">Case {b.caseId}</div>}
                    {b.expectedDeliveryDate && <div className="font-data-mono text-data-mono text-on-surface-variant">Delivery {formatDate(b.expectedDeliveryDate)}</div>}
                    {b.status === 'CANCELLED' && (
                      <span className="mt-1 inline-block">
                        <StatusChip tone="danger" icon="cancel">
                          Cancelled
                        </StatusChip>
                      </span>
                    )}
                  </Td>
                  {showOem && <Td className="font-label-ui text-label-ui text-on-surface whitespace-nowrap">{b.oem.name}</Td>}
                  <Td>
                    <div className="flex flex-col">
                      <span className={`font-label-ui text-label-ui ${b.customerName ? 'text-on-surface' : 'text-outline'}`}>{b.customerName ?? '—'}</span>
                      <span className="font-data-mono text-data-mono text-on-surface-variant">{b.phone ? `+91 ${b.phone}` : '—'}</span>
                      {b.carModel && <span className="font-data-mono text-data-mono text-bb-mint">{b.carModel}</span>}
                      {!b.detailsComplete && (
                        <span className="mt-1">
                          <StatusChip tone="warning" icon="edit_note">
                            Details incomplete
                          </StatusChip>
                        </span>
                      )}
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col">
                      <span className="font-label-ui text-label-ui text-on-surface">{b.dealer.name}</span>
                      <span className="font-label-caps text-label-caps text-bb-mint">{b.dealer.dealerCode}</span>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col">
                      <span className="font-data-mono text-data-mono text-on-surface">{b.chargerSku.modelCode}</span>
                      <span className="font-body-sm text-body-sm text-on-surface-variant">{b.chargerSku.modelName}</span>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col gap-1 items-start">
                      <StageStatusChip status={b.surveyStatus} />
                      <span className="font-data-mono text-data-mono text-on-surface-variant">
                        {formatINR(b.surveyAmountPaise)}
                        {b.surveyPaidAt ? ` • paid ${formatDate(b.surveyPaidAt)}` : ''}
                      </span>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col gap-1 items-start">
                      <StageStatusChip status={b.kitStatus} />
                      <span className="font-data-mono text-data-mono text-on-surface-variant">
                        {b.kitStatus === 'LOCKED' ? 'Waiting for survey payment' : formatINR(b.kitAmountPaise)}
                        {b.kitPaidAt ? ` • paid ${formatDate(b.kitPaidAt)}` : ''}
                      </span>
                    </div>
                  </Td>
                  <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{formatDateTime(b.updatedAt)}</Td>
                  <Td align="right">
                    <button
                      title="View detail"
                      aria-label={`Open ${b.oemBookingId}`}
                      onClick={() => navigate(`/bookings/${encodeURIComponent(b.publicId)}`)}
                      className="p-1.5 rounded hover:bg-surface-container text-on-surface-variant hover:text-on-surface"
                    >
                      <Icon name="visibility" className="text-base" />
                    </button>
                  </Td>
                </Tr>
              ))
            )}
          </Table>
        )}
        {data && data.total > 0 && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      </Card>
    </div>
  );
}
