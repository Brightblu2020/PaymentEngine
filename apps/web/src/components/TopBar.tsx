import { useAuth } from '../lib/auth';
import { initials } from '../lib/format';
import { GlobalSearch } from './GlobalSearch';

export function TopBar() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <header className="fixed top-0 left-64 right-0 h-16 bg-surface-container-low/90 backdrop-blur-xl z-40 flex items-center justify-between px-space-lg shadow-[0_1px_8px_rgba(0,0,0,0.25)]">
      <GlobalSearch />
      <div className="flex items-center gap-space-md">
        <div className="flex items-center px-space-sm py-1 rounded bg-surface-container-high">
          <span className="font-data-mono text-data-mono text-secondary">INR (₹)</span>
        </div>
        <div className="flex items-center gap-space-sm pl-space-xs">
          <div className="flex flex-col text-right">
            <span className="font-label-ui text-label-ui text-on-surface leading-none">{user.name}</span>
            <span className="font-label-caps text-label-caps text-secondary-container leading-none mt-1" data-testid="role-badge">
              {user.role}
            </span>
          </div>
          <span className="w-8 h-8 rounded-full bg-surface-container-high grid place-items-center font-label-caps text-label-caps text-primary">
            {initials(user.name)}
          </span>
        </div>
      </div>
    </header>
  );
}
