import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api, type User } from './api';
import { themeSync } from '../theme/ThemeProvider';

type AuthState = {
  user: User | null;
  /** Effective permissions from /auth/me (Step 5i). The UI hides what is missing; the API enforces it. */
  permissions: Set<string>;
  /** True when the user holds at least one of the keys. */
  can: (...keys: string[]) => boolean;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  /** Reload user and permissions (after an Admin changes access, or on focus). */
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

/** UI talks only to the API's /auth endpoints, so swapping the backend provider (Firebase) needs no UI change here. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await api<{ user: User; permissions: string[]; preferences?: { theme: string | null } }>('/auth/me');
      setUser(r.user);
      setPermissions(new Set(r.permissions ?? []));
      // Step 7c: the theme follows the user across devices.
      themeSync.onSession(r.preferences?.theme);
    } catch {
      setUser(null);
      setPermissions(new Set());
      themeSync.onSignedOut();
    }
  }, []);

  useEffect(() => {
    void refresh().finally(() => setLoading(false));
    // Access changes apply on the next request: pick them up when the user comes back to the tab.
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const r = await api<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      await refresh();
      return r.user;
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setUser(null);
    setPermissions(new Set());
    themeSync.onSignedOut();
  }, []);

  const can = useCallback((...keys: string[]) => keys.some((k) => permissions.has(k)), [permissions]);

  return <AuthContext.Provider value={{ user, permissions, can, loading, login, logout, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/**
 * Redirects to /login when signed out, and home when the user lacks access.
 * `perms`: any of these permissions; `org`: only this org type (e.g. the dealer portal).
 */
export function RequireAuth({ children, perms, org }: { children: ReactNode; perms?: string[]; org?: User['orgType'] }) {
  const { user, loading, can } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center text-on-surface-variant font-data-mono text-data-mono">Loading…</div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if ((perms && !can(...perms)) || (org && user.orgType !== org)) return <Navigate to={user.orgType === 'DEALER' ? '/dealer' : '/dashboard'} replace />;
  return <>{children}</>;
}
