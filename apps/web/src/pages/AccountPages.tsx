import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Icon, Input } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { ThemeSwitch } from '../theme/ThemeProvider';

/*
 * Step 7a public account pages: Forgot password, Set password (invite link) and Reset password (reset link).
 * Same look as the login page. The token stays in the URL and is only sent to the API.
 */

export const APP_NAME = 'BLUOps Payments Engine';

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <main className="min-h-screen w-full flex items-center justify-center p-space-md bg-surface">
      <div className="fixed top-space-md right-space-md z-10">
        <ThemeSwitch compact />
      </div>
      <div className="w-full max-w-lg relative bg-bb-surface-card rounded-xl shadow-overlay p-8 sm:p-10">
        <div className="flex flex-col items-center text-center mb-6">
          <img alt="BRIGHTBLU" src="/brightblu-mark.svg" className="w-14 h-14 rounded-xl shadow-md mb-4" />
          <div className="flex items-center gap-2 mb-2">
            <span className="font-headline-sm text-headline-sm font-bold tracking-tight text-on-surface-strong">BRIGHTBLU</span>
            <span className="px-2 py-0.5 rounded-full bg-primary-container/20 text-bb-blue-bright font-label-caps text-label-caps uppercase">{APP_NAME}</span>
          </div>
          <h1 className="font-headline-md text-headline-md text-on-surface-strong mb-1">{title}</h1>
          {subtitle && <p className="font-body-sm text-body-sm text-on-surface-variant max-w-sm">{subtitle}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}

function Notice({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <div role={ok ? 'status' : 'alert'} className={`flex items-start gap-2 px-3 py-2 rounded-lg font-body-sm text-body-sm ${ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error'}`}>
      <Icon name={ok ? 'check_circle' : 'error'} className="text-[18px] mt-0.5" />
      <span>{children}</span>
    </div>
  );
}

/** Login → "Forgot password?". Always the same answer, so it never shows whether an account exists. */
export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ message: string }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: email.trim() }) });
      setDone(r.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell title="Forgot your password?" subtitle="Enter your work email. If an account exists, we email a reset link that works for 60 minutes.">
      {done ? (
        <div className="space-y-4">
          <Notice ok>{done}. Check your inbox and spam folder.</Notice>
          <Link to="/login" className="block text-center font-label-ui text-label-ui text-bb-blue-bright hover:underline">Back to sign in</Link>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit} noValidate>
          {error && <Notice ok={false}>{error}</Notice>}
          <Input id="forgot-email" label="Work Email Address" icon="alternate_email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" variant="primary" size="lg" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>
            {busy ? 'Sending…' : 'Send reset link'}
          </Button>
          <Link to="/login" className="block text-center font-label-ui text-label-ui text-bb-blue-bright hover:underline">Back to sign in</Link>
        </form>
      )}
    </AuthShell>
  );
}

/** Same rules as the API: 10+ characters, a letter and a number, not the email. */
export function passwordProblem(pw: string, email: string): string | null {
  if (pw.length < 10) return 'Use at least 10 characters';
  const p = pw.toLowerCase();
  if (email && (p === email.toLowerCase() || p === email.toLowerCase().split('@')[0])) return 'The password cannot be your email';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use at least one letter and one number';
  return null;
}

/** 0 to 4: length, letters + numbers, upper + lower case, a symbol. */
export function passwordScore(pw: string): number {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= 10) s++;
  if (/[A-Za-z]/.test(pw) && /\d/.test(pw)) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 16) s++;
  return s;
}
const STRENGTH = [
  { label: 'Too short', bar: 'bg-bb-status-faulted' },
  { label: 'Weak', bar: 'bg-bb-status-faulted' },
  { label: 'Fair', bar: 'bg-bb-status-preparing' },
  { label: 'Good', bar: 'bg-bb-blue-bright' },
  { label: 'Strong', bar: 'bg-bb-status-available' },
];

export function StrengthMeter({ password }: { password: string }) {
  const score = passwordScore(password);
  const s = STRENGTH[score]!;
  return (
    <div aria-live="polite">
      <div className="flex gap-1" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= score ? s.bar : 'bg-surface-container-high'}`} />
        ))}
      </div>
      <span className="font-data-mono text-data-mono text-on-surface-variant">Strength: {password ? s.label : '—'}</span>
    </div>
  );
}

type LinkInfo = { name: string; email: string };
type LinkState = { kind: 'loading' } | { kind: 'ok'; info: LinkInfo } | { kind: 'bad'; code: string; message: string } | { kind: 'done'; email: string };

/** Invite (set your first password) or reset (choose a new one), from the emailed link. */
export function PasswordLinkPage({ type }: { type: 'invite' | 'reset' }) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<LinkState>({ kind: 'loading' });
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return setState({ kind: 'bad', code: 'LINK_INVALID', message: 'This link is not valid.' });
    api<LinkInfo>(`/auth/link?type=${type}&token=${encodeURIComponent(token)}`)
      .then((info) => setState({ kind: 'ok', info }))
      .catch((e) => setState({ kind: 'bad', code: e instanceof ApiError ? e.code : 'LINK_INVALID', message: e instanceof ApiError ? e.message : 'Could not check the link. Try again.' }));
  }, [token, type]);

  const title = type === 'invite' ? 'Set your password' : 'Choose a new password';
  if (state.kind === 'loading') return <AuthShell title={title}><p className="text-center text-on-surface-variant">Checking your link…</p></AuthShell>;
  if (state.kind === 'bad') {
    const what = state.code === 'LINK_EXPIRED' ? 'This link has expired' : state.code === 'LINK_USED' ? 'This link was already used' : 'This link is not valid';
    return (
      <AuthShell title={what} subtitle={type === 'invite' ? 'Ask your BRIGHTBLU admin to resend the invite.' : 'Request a new reset link. Each link works once.'}>
        <div className="space-y-4">
          {type === 'reset' ? (
            <Link to="/forgot-password" className="block"><Button variant="primary" size="lg">Request a new link</Button></Link>
          ) : (
            <Notice ok={false}>Only an admin can send a new invite. If you already set your password, sign in.</Notice>
          )}
          <Link to="/login" className="block text-center font-label-ui text-label-ui text-bb-blue-bright hover:underline">Go to sign in</Link>
        </div>
      </AuthShell>
    );
  }
  if (state.kind === 'done') {
    return (
      <AuthShell title={type === 'invite' ? 'Password set' : 'Password changed'} subtitle={type === 'reset' ? 'Every other session was signed out. We sent you an email about this change.' : undefined}>
        <div className="space-y-4">
          <Notice ok>You can now sign in as {state.email}.</Notice>
          <Link to="/login" state={{ email: state.email }} className="block"><Button variant="primary" size="lg" iconRight="arrow_forward">Sign in</Button></Link>
        </div>
      </AuthShell>
    );
  }

  const info = state.info;
  const problem = passwordProblem(pw, info.email) ?? (pw2 && pw !== pw2 ? 'The two passwords do not match' : null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem || pw !== pw2) return;
    setBusy(true);
    setError(null);
    try {
      await api(type === 'invite' ? '/auth/set-password' : '/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password: pw }) });
      setState({ kind: 'done', email: info.email });
    } catch (err) {
      if (err instanceof ApiError && err.code.startsWith('LINK_')) setState({ kind: 'bad', code: err.code, message: err.message });
      else setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const eye = (
    <button type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow((s) => !s)} className="text-outline hover:text-on-surface-strong transition-colors flex">
      <Icon name={show ? 'visibility_off' : 'visibility'} className="text-[20px]" />
    </button>
  );
  return (
    <AuthShell title={title} subtitle="At least 10 characters, with a letter and a number.">
      <form className="space-y-4" onSubmit={submit} noValidate>
        {error && <Notice ok={false}>{error}</Notice>}
        <Input id="link-name" label="Name" value={info.name} readOnly />
        <Input id="link-email" label="Email" value={info.email} readOnly />
        <Input id="new-password" label="New password" icon="lock" type={show ? 'text' : 'password'} autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} trailing={eye} error={tried ? (passwordProblem(pw, info.email) ?? undefined) : undefined} />
        <StrengthMeter password={pw} />
        <Input id="confirm-password" label="Confirm password" icon="lock" type={show ? 'text' : 'password'} autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} error={tried && pw !== pw2 ? 'The two passwords do not match' : undefined} />
        <Button type="submit" variant="primary" size="lg" disabled={busy || !pw || !pw2}>
          {busy ? 'Saving…' : type === 'invite' ? 'Set password' : 'Change password'}
        </Button>
      </form>
    </AuthShell>
  );
}
