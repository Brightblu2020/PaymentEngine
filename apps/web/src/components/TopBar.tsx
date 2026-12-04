import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth';
import { OemBadge, useOem } from '../lib/oem';
import { initials } from '../lib/format';
import { ThemeSwitch } from '../theme/ThemeProvider';
import { GlobalSearch } from './GlobalSearch';

export function TopBar() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <header className="fixed top-0 left-64 right-0 h-16 bg-surface-container-low/90 backdrop-blur-xl z-40 flex items-center justify-between px-space-lg shadow-topbar">
      <GlobalSearch />
      <div className="flex items-center gap-space-md">
        {user.orgType === 'BRIGHTBLU' ? <OemSwitcher /> : <OwnOem />}
        <div className="flex items-center px-space-sm py-1 rounded bg-surface-container-high">
          <span className="font-data-mono text-data-mono text-secondary">INR (₹)</span>
        </div>
        <UserMenu name={user.name} role={user.role} />
      </div>
    </header>
  );
}

/** Name, role and avatar open the user menu (theme: Light / Dark / System). */
function UserMenu({ name, role }: { name: string; role: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label="User menu" data-testid="user-menu" onClick={() => setOpen((o) => !o)} className="flex items-center gap-space-sm pl-space-xs rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-bb-border-focus">
        <div className="flex flex-col text-right">
          <span className="font-label-ui text-label-ui text-on-surface leading-none">{name}</span>
          <span className="font-label-caps text-label-caps text-secondary-container leading-none mt-1" data-testid="role-badge">
            {role}
          </span>
        </div>
        <span className="w-8 h-8 rounded-full bg-surface-container-high grid place-items-center font-label-caps text-label-caps text-primary">{initials(name)}</span>
      </button>
      {open && (
        <div role="menu" aria-label="User menu" className="absolute right-0 mt-2 w-max rounded-xl bg-surface-container-low shadow-overlay p-space-sm flex flex-col gap-space-xs z-50">
          <span className="font-label-caps text-label-caps text-on-surface-variant px-1">THEME</span>
          <ThemeSwitch />
        </div>
      )}
    </div>
  );
}

/** OEM users: their OEM's logo and name, no switcher (they only ever see their own OEM). */
function OwnOem() {
  const { oems } = useOem();
  const { user } = useAuth();
  const own = oems.find((o) => o.id === user?.oemId);
  return own ? (
    <span className="flex items-center bg-surface-container-high rounded px-space-sm py-1" data-testid="own-oem">
      <OemBadge oem={own} size={20} />
    </span>
  ) : null;
}

/** "All OEMs" or one OEM. Remembered per user on the server; every list, dashboard and report follows it. */
function OemSwitcher() {
  const { oems, selected, setSelected } = useOem();
  const [busy, setBusy] = useState(false);
  if (oems.length < 2) return null;
  return (
    <label className="flex items-center gap-1.5 bg-surface-container-high rounded px-space-sm py-1 shadow-control">
      <span className="material-symbols-outlined text-secondary text-base" aria-hidden>
        factory
      </span>
      <select
        aria-label="OEM"
        disabled={busy}
        value={selected ?? ''}
        onChange={async (e) => {
          setBusy(true);
          try {
            await setSelected(e.target.value || null);
          } finally {
            setBusy(false);
          }
        }}
        className="bg-transparent text-on-surface font-label-ui text-label-ui outline-none cursor-pointer"
      >
        <option value="">All OEMs</option>
        {oems.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
            {o.status !== 'ACTIVE' ? ` (${o.status.toLowerCase()})` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
