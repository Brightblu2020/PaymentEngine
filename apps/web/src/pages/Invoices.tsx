import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Card, EmptyState, Icon, Pagination, PageHeader, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr } from '../components/ui';
import { Money, Num } from '../components/CountUp';
import { api, type DealerOption, type InvoiceList } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatCount, formatDate, formatINR } from '../lib/format';
import { INVOICE_STATUS } from '../lib/status';
import { useOem } from '../lib/oem';

const FILTERS = ['q', 'status', 'dealerId', 'tax', 'from', 'to'] as const;

function Tile({ label, value, sub, tone, bar, icon }: { label: string; value: React.ReactNode; sub?: string; tone: string; bar: string; icon: string }) {
  return (
    <div className={`animate-rise bg-surface-container-low rounded-xl p-space-md shadow border-t-2 ${bar} flex flex-col gap-1`}>
      <div className="flex items-center justify-between text-on-surface-variant">
        <span className="font-label-caps text-label-caps">{label}</span>
        <Icon name={icon} className={`text-base ${tone}`} />
      </div>
      <span className={`font-headline-lg text-headline-lg font-bold ${tone}`}>{value}</span>
      {sub && <span className="font-data-mono text-data-mono text-on-surface-variant">{sub}</span>}
    </div>
  );
}

export function Invoices() {
  // With "All OEMs" selected, lists show which OEM each row belongs to.
  const showOem = !useOem().selected;
  const { user, can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<InvoiceList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dealers, setDealers] = useState<DealerOption[]>([]);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [tick, setTick] = useState(0);
  const canRetry = can('invoices.retry');
  const qs = params.toString();
  const page = Number(params.get('page') ?? '1') || 1;

  useEffect(() => {
    // Accountant cannot call /dealers; the dealer filter is simply hidden then.
    if (canRetry) api<{ items: DealerOption[] }>('/dealers').then((r) => setDealers(r.items)).catch(() => setDealers([]));
  }, [canRetry]);

  useEffect(() => {
    setLoading(true);
    api<InvoiceList>(`/invoices${qs ? `?${qs}` : ''}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [qs, tick]);

  useEffect(() => {
    const t = setTimeout(() => (params.get('q') ?? '') !== search.trim() && setFilter('q', search.trim()), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function setFilter(k: string, v: string) {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    setParams(next);
  }
  const exportQs = new URLSearchParams([...params].filter(([k]) => k !== 'page')).toString();
  const retry = async (id: string) => {
    await api(`/invoices/${id}/retry`, { method: 'POST' }).catch(() => undefined);
    setTick((t) => t + 1);
  };

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Tax Invoices"
        subtitle="Invoices for EV site surveys and installation kits, billed to the dealer. Numbers come from Zoho Books; until a tax invoice is created in Zoho it shows Pending Zoho number."
        actions={
          <>
            <a href={`/api/v1/invoices/export.csv${exportQs ? `?${exportQs}` : ''}`}>
              <Button icon="download">Export CSV</Button>
            </a>
            <a href={`/api/v1/invoices/export.pdf${exportQs ? `?${exportQs}` : ''}`}>
              <Button variant="primary" icon="picture_as_pdf">
                Export PDF
              </Button>
            </a>
          </>
        }
      />

      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-sm">
          <Tile label="TOTAL INVOICED" value={<Money v={data.summary.totalPaise} />} sub={`${formatCount(data.summary.count)} invoices (filtered)`} tone="text-on-surface" bar="border-bb-blue-bright" icon="receipt_long" />
          <Tile label="GST COLLECTED" value={<Money v={data.summary.taxPaise} />} sub="CGST + SGST + IGST" tone="text-secondary" bar="border-secondary-container" icon="account_balance" />
          <Tile label="ZOHO FAILED" value={<Num v={data.summary.failed} />} sub="Need a retry" tone={data.summary.failed ? 'text-bb-status-faulted' : 'text-on-surface'} bar="border-bb-status-faulted" icon="warning" />
        </div>
      )}

      <Card className="p-space-md grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-space-sm items-center">
        <div className="relative xl:col-span-2">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
          <input
            aria-label="Search invoices"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Invoice number, booking ID or dealer"
            className="w-full bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-4 py-2.5 rounded-lg outline-none placeholder:text-outline focus:shadow-focus-ring"
          />
        </div>
        <Select aria-label="Tax type" value={params.get('tax') ?? ''} onChange={(e) => setFilter('tax', e.target.value)}>
          <option value="">All tax types</option>
          <option value="INTRA">CGST + SGST</option>
          <option value="INTER">IGST</option>
        </Select>
        <Select aria-label="Zoho status" value={params.get('status') ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">All Zoho statuses</option>
          {Object.entries(INVOICE_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
        {dealers.length > 0 && (
          <Select aria-label="Dealer" value={params.get('dealerId') ?? ''} onChange={(e) => setFilter('dealerId', e.target.value)}>
            <option value="">All dealers</option>
            {dealers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex items-center gap-1 bg-surface-container rounded-lg px-2 py-2 shadow-control">
          <Icon name="calendar_today" className="text-secondary text-base" />
          <input aria-label="From" type="date" value={params.get('from') ?? ''} onChange={(e) => setFilter('from', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme min-w-0" />
          <input aria-label="To" type="date" value={params.get('to') ?? ''} onChange={(e) => setFilter('to', e.target.value)} className="bg-transparent text-on-surface font-data-mono text-data-mono outline-none scheme-theme min-w-0" />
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
            Reset
          </Button>
        )}
      </Card>

      <Card className="flex flex-col">
        {error ? (
          <EmptyState icon="error" title="Could not load invoices">
            {error}
          </EmptyState>
        ) : (
          <Table
            head={
              <>
                <Th>Invoice number</Th>
                {showOem && <Th>OEM</Th>}
                <Th>Booking &amp; stage</Th>
                <Th>Dealer &amp; state</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">Tax</Th>
                <Th align="right">Total</Th>
                <Th>Zoho status</Th>
                <Th align="right">PDF</Th>
              </>
            }
            empty={
              !loading &&
              data?.items.length === 0 && (
                <EmptyState icon="receipt_long" title="No invoices yet">
                  Invoices appear here after a payment is received.
                </EmptyState>
              )
            }
          >
            {loading && !data ? (
              <SkeletonRows cols={8} />
            ) : (
              data?.items.map((i) => {
                const st = INVOICE_STATUS[i.status]!;
                return (
                  <Tr key={i.id}>
                    <Td>
                      <div className="flex flex-col">
                        <span className="font-data-mono text-data-mono font-semibold text-bb-blue-bright whitespace-nowrap">{i.invoiceNumber}</span>
                        <span className="font-data-mono text-data-mono text-on-surface-variant">{formatDate(i.documentDate ?? i.createdAt)}</span>
                      </div>
                    </Td>
                    {showOem && <Td className="font-label-ui text-label-ui text-on-surface whitespace-nowrap">{i.oem.name}</Td>}
                    <Td>
                      <div className="flex flex-col">
                        {can('bookings.view') ? (
                          <Link to={`/bookings/${encodeURIComponent(i.publicId)}`} className="font-data-mono text-data-mono text-on-surface hover:underline">
                            {i.bookingId}
                          </Link>
                        ) : (
                          <span className="font-data-mono text-data-mono text-on-surface">{i.bookingId}</span>
                        )}
                        <span className="font-label-caps text-label-caps text-secondary">{i.stage === 'SURVEY' ? 'SITE SURVEY' : 'INSTALLATION KIT'}</span>
                      </div>
                    </Td>
                    <Td>
                      <div className="flex flex-col">
                        <span className="font-label-ui text-label-ui text-on-surface">{i.dealer.name}</span>
                        <span className="font-data-mono text-data-mono text-on-surface-variant">{i.dealer.state ?? '—'}</span>
                      </div>
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono whitespace-nowrap">
                      {formatINR(i.taxablePaise)}
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono whitespace-nowrap">
                      {i.igstPaise > 0 ? (
                        <span className="text-secondary">IGST 18%: {formatINR(i.igstPaise)}</span>
                      ) : (
                        <span className="flex flex-col">
                          <span>CGST 9%: {formatINR(i.cgstPaise)}</span>
                          <span>SGST 9%: {formatINR(i.sgstPaise)}</span>
                        </span>
                      )}
                    </Td>
                    <Td align="right" className="font-data-mono text-data-mono font-semibold text-secondary whitespace-nowrap">
                      {formatINR(i.totalPaise)}
                    </Td>
                    <Td>
                      <div className="flex flex-col items-start gap-1">
                        <StatusChip tone={st.tone} icon={st.icon} title={st.hint}>
                          {st.label}
                        </StatusChip>
                        {i.lastError && <span className="font-body-sm text-body-sm text-error max-w-[220px]">{i.lastError}</span>}
                        {(i.status === 'FAILED' || !!i.lastError) && canRetry && (
                          <Button size="sm" variant="soft" icon="refresh" onClick={() => retry(i.id)}>
                            Retry
                          </Button>
                        )}
                      </div>
                    </Td>
                    <Td align="right">
                      {i.hasPdf ? (
                        <a href={`/api/v1/invoices/${i.id}/pdf`} title="Download PDF" aria-label={`Download ${i.invoiceNumber}`} className="inline-flex p-1.5 rounded hover:bg-surface-container text-on-surface-variant hover:text-on-surface">
                          <Icon name="picture_as_pdf" className="text-base" />
                        </a>
                      ) : (
                        <span className="font-data-mono text-data-mono text-outline">Not ready</span>
                      )}
                    </Td>
                  </Tr>
                );
              })
            )}
          </Table>
        )}
        {data && data.total > 0 && (
          <Pagination
            page={page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={data.pageSize}
            noun="invoices"
            onPage={(p) => {
              const next = new URLSearchParams(params);
              if (p > 1) next.set('page', String(p));
              else next.delete('page');
              setParams(next);
            }}
          />
        )}
      </Card>
    </div>
  );
}
