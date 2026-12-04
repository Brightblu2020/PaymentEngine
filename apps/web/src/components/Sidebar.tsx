import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { initials } from '../lib/format';
import { navFor } from '../lib/nav';
import { Icon, RoleBadge } from './ui';
import { useOem } from '../lib/oem';

export function Sidebar() {
  const { selectedOem, oems } = useOem();
  const { user, logout, permissions, can } = useAuth();
  // OEM and dealer users always see their own OEM in the header.
  const headerOem = user && user.orgType !== 'BRIGHTBLU' ? (oems.find((o) => o.id === user.oemId) ?? null) : selectedOem;
  const navigate = useNavigate();
  if (!user) return null;

  const onLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <aside className="fixed left-0 top-0 h-screen w-64 bg-surface-container-low z-50 flex flex-col justify-between overflow-y-auto">
      <div className="flex flex-col">
        <div className="h-16 px-space-md flex items-center gap-space-sm bg-surface-container-lowest">
          <img alt="BRIGHTBLU" src="/brightblu-mark.svg" className="h-8 w-8" />
          <div className="flex flex-col min-w-0">
            <span className="font-label-ui text-label-ui uppercase tracking-wider text-primary truncate">BLUOps Payments Engine</span>
            <span className="font-label-caps text-label-caps text-secondary-container truncate">{headerOem ? `${headerOem.name} EV` : 'EV CHARGING'} {user.orgType === 'OEM' ? 'VIEW' : user.orgType === 'DEALER' ? 'DEALER' : 'OPERATIONS'}</span>
          </div>
        </div>
        {user.orgType !== 'DEALER' && can('bookings.create') && (
          <div className="px-space-md pt-space-md">
            <Link
              to="/bookings/new"
              className="flex items-center justify-center gap-space-xs w-full py-2 rounded-lg bg-primary-container text-on-primary-container font-label-ui text-label-ui hover:brightness-110 shadow-glow-primary transition-all"
            >
              <Icon name="add" className="text-base" />
              New Booking
            </Link>
          </div>
        )}
        <nav className="flex flex-col gap-space-xs px-space-sm py-space-md" aria-label="Main">
          {navFor(user.orgType, permissions).map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                `flex items-center justify-between px-space-md py-space-sm rounded-lg transition-all ${
                  isActive
                    ? 'bg-primary-container text-on-primary-container shadow-glow-primary'
                    : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
                }`
              }
            >
              <span className="flex items-center gap-space-sm">
                <Icon name={item.icon} className="text-base" />
                <span className="font-label-ui text-label-ui">{item.label}</span>
              </span>
              {item.badge && (
                <span className="font-label-caps text-label-caps bg-surface-container-highest text-secondary-fixed px-1.5 py-0.5 rounded-full">
                  {item.badge}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
      </div>
      <div className="flex flex-col p-space-sm bg-surface-container-lowest gap-space-xs">
        <div className="flex items-center justify-between px-space-sm py-space-xs rounded bg-surface-container">
          <span className="font-label-caps text-label-caps text-on-surface-variant">SIGNED IN AS</span>
          <RoleBadge role={user.role} />
        </div>
        <div className="flex items-center justify-between pt-space-xs px-space-xs">
          <div className="flex items-center gap-space-sm min-w-0">
            <span className="w-8 h-8 rounded-full bg-surface-container-high grid place-items-center font-label-caps text-label-caps text-primary">
              {initials(user.name)}
            </span>
            <div className="flex flex-col min-w-0">
              <span className="font-label-ui text-label-ui text-on-surface truncate">{user.name}</span>
              <span className="font-data-mono text-data-mono text-on-surface-variant truncate">v0.1.0</span>
            </div>
          </div>
          <button
            aria-label="Sign out"
            title="Sign out"
            onClick={onLogout}
            className="p-1.5 text-on-surface-variant hover:text-error hover:bg-surface-container rounded-lg transition-colors"
          >
            <Icon name="logout" className="text-base" />
          </button>
        </div>
      </div>
    </aside>
  );
}
