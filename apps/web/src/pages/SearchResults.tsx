import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { SearchResult } from '../components/GlobalSearch';
import { Card, CardHeader, EmptyState, Icon, PageHeader } from '../components/ui';
import { api } from '../lib/api';

export function SearchResults() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const [data, setData] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) return;
    setData(null);
    api<SearchResult>(`/search?q=${encodeURIComponent(q)}&limit=50`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [q]);

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader title={`Search: “${q}”`} subtitle="Booking ID, invoice number, Razorpay payment/link ID, charger SKU, customer phone or name, dealer name or code." />
      {error && <EmptyState icon="error" title="Search failed">{error}</EmptyState>}
      {q.trim().length < 2 && <EmptyState icon="search" title="Type at least 2 characters in the search box" />}
      {data && data.groups.every((g) => g.items.length === 0) && <EmptyState icon="search_off" title="No matches" />}
      {data?.groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <Card key={g.key}>
            <CardHeader title={g.label} accent="cyan" subtitle={`${g.total} MATCH${g.total === 1 ? '' : 'ES'}${g.total > g.items.length ? ` • SHOWING ${g.items.length}` : ''}`} />
            <ul className="divide-y divide-surface-container-high/60">
              {g.items.map((it) => (
                <li key={it.id}>
                  <Link to={it.href} className="flex items-center justify-between px-space-md py-3 hover:bg-surface-container">
                    <span className="flex flex-col">
                      <span className="font-label-ui text-label-ui text-on-surface">{it.title}</span>
                      <span className="font-data-mono text-data-mono text-on-surface-variant">{it.subtitle}</span>
                    </span>
                    <Icon name="chevron_right" className="text-outline" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
    </div>
  );
}
