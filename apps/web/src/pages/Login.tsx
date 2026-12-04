import { useEffect, useState, type FormEvent } from 'react';
import { ThemeSwitch } from '../theme/ThemeProvider';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button, Icon, Input } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

export function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState(() => (location.state as { email?: string } | null)?.email ?? '');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authMode, setAuthMode] = useState<string | null>(null);

  useEffect(() => {
    api<{ mode: string }>('/auth/config')
      .then((r) => setAuthMode(r.mode))
      .catch(() => setAuthMode(null));
  }, []);

  if (user) return <Navigate to="/dashboard" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== '/login' ? from : '/dashboard', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen w-full flex items-center justify-center p-space-md bg-surface">
      <div className="fixed top-space-md right-space-md z-10">
        <ThemeSwitch compact />
      </div>
      <div className="flex flex-col w-full items-center justify-center relative overflow-hidden py-12 px-4 selection:bg-secondary selection:text-on-selection">
        {/* Ambient backlight */}
        <div className="absolute -top-40 -left-40 w-96 h-96 rounded-full bg-primary-container/20 blur-[130px] pointer-events-none" />
        <div className="absolute -bottom-40 -right-40 w-[30rem] h-[30rem] rounded-full bg-secondary-container/15 blur-[160px] pointer-events-none" />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[44rem] h-[44rem] rounded-full bg-bb-navy/30 blur-[180px] pointer-events-none" />

        {/* Status strip */}
        <aside className="relative w-full max-w-lg mb-4 flex items-center justify-between px-3 py-1.5 rounded-lg bg-surface-container-lowest/80 backdrop-blur-md shadow-sm">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-bb-status-available opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-bb-status-available" />
            </span>
            <span className="font-data-mono text-data-mono text-on-surface-variant uppercase tracking-wider">Internal access only</span>
          </div>
          {authMode === 'test' && (
            <span
              data-testid="test-login-mode"
              className="font-label-caps text-label-caps bg-bb-status-preparing/20 text-bb-status-preparing px-2 py-0.5 rounded"
            >
              TEST LOGIN MODE
            </span>
          )}
        </aside>

        {/* Card */}
        <div className="w-full max-w-lg relative bg-bb-surface-card rounded-xl shadow-overlay p-8 sm:p-10">
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-5 group">
              <div className="absolute inset-0 rounded-full bg-secondary blur-md opacity-40 group-hover:opacity-75 transition-opacity duration-300" />
              <img alt="BRIGHTBLU" src="/brightblu-mark.svg" className="relative w-16 h-16 rounded-xl shadow-md" />
            </div>
            <div className="flex items-center gap-2 mb-2">
              <span className="font-headline-sm text-headline-sm font-bold tracking-tight text-on-surface-strong">BRIGHTBLU</span>
              <span className="px-2 py-0.5 rounded-full bg-primary-container/20 text-bb-blue-bright font-label-caps text-label-caps uppercase">
                BLUOps Payments Engine
              </span>
            </div>
            <h1 className="font-headline-md text-headline-md text-on-surface-strong mb-1">EV Charging Operations</h1>
            <p className="font-body-sm text-body-sm text-on-surface-variant max-w-sm">
              Internal gateway for EV home-charger survey &amp; installation kit collections from OEM dealerships.
            </p>
          </div>

          <div className="my-7 w-full h-[2px] bg-gradient-to-r from-transparent via-bb-border-subtle to-transparent relative">
            <div className="absolute left-1/2 -translate-x-1/2 -top-[1px] w-12 h-[3px] bg-bb-status-faulted rounded-full shadow-bar-login" />
          </div>

          <form className="space-y-4" onSubmit={onSubmit} noValidate>
            {error && (
              <div role="alert" className="flex items-center gap-2 px-3 py-2 rounded-lg bg-bb-status-faulted/15 text-error font-body-sm text-body-sm">
                <Icon name="error" className="text-[18px]" />
                {error}
              </div>
            )}
            <Input
              id="work-email"
              label="Work Email Address"
              icon="alternate_email"
              type="email"
              autoComplete="email"
              placeholder="name@brightblu.com"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              id="password-input"
              label="Password"
              icon="lock"
              type={showPwd ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="••••••••••••"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              trailing={
                <button
                  type="button"
                  aria-label={showPwd ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPwd((s) => !s)}
                  className="text-outline hover:text-on-surface-strong transition-colors flex"
                >
                  <Icon name={showPwd ? 'visibility_off' : 'visibility'} className="text-[20px]" />
                </button>
              }
            />
            <div className="flex justify-end -mt-2">
              <Link to="/forgot-password" className="font-label-ui text-label-ui text-bb-blue-bright hover:underline">
                Forgot password?
              </Link>
            </div>
            <div className="pt-2">
              <Button type="submit" variant="primary" size="lg" iconRight="arrow_forward" disabled={busy || !email || !password}>
                {busy ? 'Signing in…' : 'Sign In to BLUOps Payments Engine'}
              </Button>
            </div>
          </form>

          <div className="mt-8 bg-surface-container-lowest/60 -mx-8 -mb-8 sm:-mx-10 sm:-mb-10 p-5 rounded-b-xl">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
              <div className="flex items-center gap-2 font-data-mono text-data-mono text-outline">
                <Icon name="verified_user" className="text-[16px] text-bb-blue-bright" />
                <span>Session expires after 8 hours</span>
              </div>
              <span className="font-data-mono text-data-mono text-on-surface-variant">Currency: INR (₹)</span>
            </div>
          </div>
        </div>

        <footer className="relative mt-8 text-center font-data-mono text-data-mono text-outline">
          © BRIGHTBLU Charging Private Limited. Internal use only.
        </footer>
      </div>
    </main>
  );
}
