import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { Icon, cx } from './ui';

export type SearchGroup = { key: string; label: string; total: number; items: { id: string; title: string; subtitle: string; href: string }[] };
export type SearchResult = { q: string; groups: SearchGroup[] };

const ICON: Record<string, string> = { bookings: 'electric_bolt', invoices: 'receipt_long', dealers: 'storefront' };

/** Top-bar search: 300 ms debounce, grouped dropdown, ↑ ↓ Enter Esc, "/" or Ctrl+K to focus. */
export function GlobalSearch() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(-1);

  const flat = useMemo(() => data?.groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.key }))) ?? [], [data]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    };
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setData(null);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      api<SearchResult>(`/search?q=${encodeURIComponent(term)}`)
        .then((d) => {
          setData(d);
          setActive(-1);
        })
        .catch(() => setData(null))
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const go = (href: string) => {
    setOpen(false);
    setQ('');
    navigate(href);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0 && flat[active]) go(flat[active].href);
      else if (q.trim().length >= 2) go(`/search?q=${encodeURIComponent(q.trim())}`);
    } else if (e.key === 'Escape') {
      setOpen(false);
      input.current?.blur();
    }
  };

  let idx = -1;
  return (
    <div ref={box} className="relative flex-1 max-w-xl mr-space-md">
      <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={open && q.trim().length >= 2}
        aria-controls="global-search-results"
        aria-activedescendant={active >= 0 ? `gs-${active}` : undefined}
        placeholder="Search booking ID, invoice, Razorpay ID, phone, customer, dealer…"
        className="w-full bg-surface-container-high text-on-surface font-body-sm text-body-sm pl-10 pr-16 py-2 rounded-lg outline-none placeholder:text-outline focus:ring-1 focus:ring-bb-border-focus"
      />
      <span className="absolute right-3 top-1/2 -translate-y-1/2 font-label-caps text-label-caps text-outline bg-surface-container px-1.5 py-0.5 rounded pointer-events-none">CTRL K</span>
      {open && q.trim().length >= 2 && (
        <div id="global-search-results" role="listbox" className="absolute z-50 mt-1 w-full max-h-[70vh] overflow-y-auto rounded-xl bg-surface-container-low shadow-overlay p-space-xs">
          {loading && !data && <p className="px-3 py-2 font-body-sm text-body-sm text-on-surface-variant">Searching…</p>}
          {data && data.groups.every((g) => g.items.length === 0) && <p className="px-3 py-3 font-body-sm text-body-sm text-on-surface-variant">No matches for “{data.q}”.</p>}
          {data?.groups
            .filter((g) => g.items.length > 0)
            .map((g) => (
              <div key={g.key} className="py-1">
                <div className="px-3 py-1 flex items-center justify-between font-label-caps text-label-caps text-on-surface-variant">
                  <span>{g.label.toUpperCase()}</span>
                  {g.total > g.items.length && <span>{g.total} total</span>}
                </div>
                {g.items.map((it) => {
                  idx++;
                  const i = idx;
                  return (
                    <button
                      key={`${g.key}-${it.id}`}
                      id={`gs-${i}`}
                      role="option"
                      aria-selected={active === i}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(it.href)}
                      className={cx('w-full text-left px-3 py-2 rounded-lg flex items-center gap-2', active === i ? 'bg-primary-container/30' : 'hover:bg-surface-container-high')}
                    >
                      <Icon name={ICON[g.key] ?? 'search'} className="text-secondary text-base" />
                      <span className="flex flex-col min-w-0">
                        <span className="font-label-ui text-label-ui text-on-surface truncate">{it.title}</span>
                        <span className="font-data-mono text-data-mono text-on-surface-variant truncate">{it.subtitle}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          <button onClick={() => go(`/search?q=${encodeURIComponent(q.trim())}`)} className="w-full text-left px-3 py-2 rounded-lg font-label-ui text-label-ui text-secondary hover:bg-surface-container-high">
            See all results for “{q.trim()}” (Enter)
          </button>
        </div>
      )}
    </div>
  );
}
