import { useMemo, useState } from 'react';
import { Button, Card, Icon, StatusChip, cx } from '../components/ui';
import { api, ApiError } from '../lib/api';

export type EmailTemplateKey =
  | 'PAYMENT_REQUEST_LINK'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CANCELLED'
  | 'PAYMENT_RECEIVED'
  | 'RECEIPT'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED';
type Template = { subject: string; body: string; keepInThread: boolean };
/** GET /settings (global default copies) or GET /oems/:id/email (one OEM's templates and sender). */
export type EmailData = {
  from: string;
  supportContact: string;
  refundInitiatedEnabled?: boolean;
  templates: Record<EmailTemplateKey, Template>;
  defaults?: Record<EmailTemplateKey, Template>;
  /** OEM only */
  senderName?: string | null;
  showLogo?: boolean;
  hasLogo?: boolean;
  oemSupportContact?: string | null;
  labels: Record<EmailTemplateKey, string>;
  starters: EmailTemplateKey[];
  inThreadSubject: string;
  subjectWarning: string;
  placeholders: string[];
};

const SAMPLE: Record<string, string> = {
  booking_id: 'HND-2026-0001',
  dealer_name: 'Arya Motors Mumbai',
  oem_name: 'Honda',
  oem_booking_id: 'HND-2026-0001',
  customer_name: 'Neha Kulkarni',
  stage: 'Site Survey',
  amount: '₹1,770',
  gst_breakdown: '₹1,500 + ₹270 GST at 18%',
  invoice_number: 'BB/HD/26-27/0001',
  payment_link: 'https://rzp.io/i/sample',
  refund_amount: '₹1,770',
  refund_id: 'rfnd_SAMPLE123',
  refund_type: 'full refund',
  original_amount: '₹1,770',
  remaining_amount: '₹0',
  reason: 'Payment declined by the bank',
  company_name: 'BrightBlu',
  date: '28 Nov 2026',
};

const plain = (t: Record<EmailTemplateKey, Template>) =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { subject: v.subject, body: v.body, keepInThread: v.keepInThread }])) as Record<EmailTemplateKey, Template>;

/**
 * Subject + body per template, the one-thread-per-booking subject rule, preview and a 2-email test.
 * Without `oem`: Global settings → Default email templates (copied into new OEMs, never sent).
 * With `oem`: OEM settings → Email templates (what that OEM's dealers receive), plus sender name and logo.
 */
export function EmailSettings({ email, onSaved, oem }: { email: EmailData; onSaved: () => Promise<unknown> | void; oem?: { id: string; name: string } }) {
  const [templates, setTemplates] = useState(() => plain(email.templates));
  const [support, setSupport] = useState(email.supportContact);
  const [refundInitiated, setRefundInitiated] = useState(!!email.refundInitiatedEnabled);
  const [senderName, setSenderName] = useState(email.senderName ?? '');
  const [showLogo, setShowLogo] = useState(!!email.showLogo);
  const base = oem ? `/oems/${oem.id}/email` : '/settings/email';
  const [key, setKey] = useState<EmailTemplateKey>('PAYMENT_REQUEST_LINK');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const tpl = templates[key];
  const isStarter = email.starters.includes(key);
  const set = (patch: Partial<Template>) => setTemplates({ ...templates, [key]: { ...tpl, ...patch } });
  const unknown = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].filter((p) => !email.placeholders.includes(p));

  // Validation for every template (subject required, <= 150 characters, known placeholders).
  const problems = useMemo(() => {
    const out: Partial<Record<EmailTemplateKey, string[]>> = {};
    for (const k of Object.keys(templates) as EmailTemplateKey[]) {
      const t = templates[k];
      const p: string[] = [];
      if (!t.subject.trim()) p.push('Subject is required');
      if (t.subject.length > 150) p.push('Subject: max 150 characters');
      if (!t.body.trim()) p.push('Body is required');
      const u = unknown(`${t.subject} ${t.body}`);
      if (u.length) p.push(`Unknown placeholders: ${u.map((x) => `{${x}}`).join(', ')}`);
      if (p.length) out[k] = p;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates]);

  const threadSubject = templates.PAYMENT_REQUEST_LINK.subject.replace(/\{(\w+)\}/g, (_m, k: string) => SAMPLE[k] ?? '');
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_m, k: string) => (k === 'thread_subject' ? threadSubject : k === 'support_contact' ? support : (SAMPLE[k] ?? ''))).replace(/\s*\(\s*\)/g, '');
  const customInThread = !isStarter && tpl.subject.trim() !== email.inThreadSubject;
  const effectiveSubject = isStarter ? fill(tpl.subject) : customInThread && !tpl.keepInThread ? fill(tpl.subject) : `Re: ${threadSubject}`;

  const call = async (path: string, method: 'PUT' | 'POST', body: unknown, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ changed?: string[]; warning?: string | null }>(path, { method, body: JSON.stringify(body) });
      setMsg({ ok: true, text: r.changed && r.changed.length === 0 ? 'Nothing changed.' : r.warning ? `${ok} Warning: ${r.warning}` : ok });
      if (method === 'PUT') await onSaved();
    } catch (e) {
      const details = e instanceof ApiError ? (e.details?.problems as Record<string, string[]> | undefined) : undefined;
      setMsg({ ok: false, text: details ? `Unknown placeholders: ${Object.entries(details).map(([k, v]) => `${email.labels[k as EmailTemplateKey]}: ${v.join(', ')}`).join('; ')}` : e instanceof Error ? e.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-space-lg flex flex-col gap-space-md">
      <h2 className="font-headline-sm text-headline-sm text-on-surface">{oem ? `${oem.name} dealer emails` : 'Default dealer emails'}</h2>
      <div className="rounded-lg bg-surface-container-lowest px-space-md py-2 font-body-sm text-body-sm text-on-surface-variant flex items-start gap-2">
        <Icon name="forum" className="text-secondary text-base mt-0.5" />
        <span>
          Every booking has <strong className="text-on-surface">one email thread</strong> (Survey, Installation Kit and all follow-ups). The first email’s subject (Payment request) starts the thread and is fully editable. Later emails use “Re: {'{thread_subject}'}” so Gmail and Outlook keep them together.
        </span>
      </div>
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
        <label className="flex flex-col gap-1">
          <span className="font-label-caps text-label-caps text-on-surface-variant">NO-REPLY SENDER (FROM ENV, NO REPLY-TO)</span>
          <input readOnly value={email.from} className="bg-surface-container-high text-on-surface-variant font-data-mono px-3 py-2 rounded-lg cursor-not-allowed" />
        </label>
        {oem ? (
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">SENDER DISPLAY NAME (OPTIONAL)</span>
            <input value={senderName} maxLength={100} onChange={(e) => setSenderName(e.target.value)} placeholder={`${oem.name} Home Charging – BrightBlu`} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">SUPPORT CONTACT (EMAIL FOOTER, ALL OEMS WITHOUT THEIR OWN)</span>
            <input value={support} onChange={(e) => setSupport(e.target.value)} className="bg-surface-container text-on-surface font-data-mono px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
        )}
      </div>
      {oem && (
        <div className="flex flex-wrap items-center gap-space-md font-body-sm text-body-sm text-on-surface-variant">
          <label className={cx('inline-flex items-center gap-2', email.hasLogo ? 'text-on-surface' : 'opacity-60')}>
            <input type="checkbox" checked={showLogo} disabled={!email.hasLogo} onChange={(e) => setShowLogo(e.target.checked)} />
            Show the {oem.name} logo in the email header {!email.hasLogo && '(upload a logo in Profile first)'}
          </label>
          <span>
            Support contact in the footer: <span className="font-data-mono text-on-surface">{support}</span> {email.oemSupportContact ? `(${oem.name}'s own, set in Profile)` : '(global; set one in Profile)'}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-space-md">
        <div className="flex flex-col gap-1">
          {(Object.keys(email.labels) as EmailTemplateKey[]).map((k) => (
            <button key={k} onClick={() => setKey(k)} className={cx('text-left px-3 py-2 rounded-lg font-label-ui text-label-ui flex items-center justify-between gap-2', key === k ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-on-surface-variant hover:text-on-surface')}>
              {email.labels[k]}
              {problems[k] && <Icon name="error" className="text-base text-error" />}
            </button>
          ))}
          {!oem && (
            <label className="mt-space-sm inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
              <input type="checkbox" checked={refundInitiated} onChange={(e) => setRefundInitiated(e.target.checked)} />
              Send “Refund initiated” on approval (all OEMs)
            </label>
          )}
        </div>

        <div className="flex flex-col gap-space-sm min-w-0">
          <div className="flex items-center gap-2">
            <StatusChip tone={isStarter ? 'primary' : 'muted'}>{isStarter ? 'STARTS THE THREAD' : 'IN THREAD'}</StatusChip>
            {key === 'REFUND_INITIATED' && !oem && !refundInitiated && <StatusChip tone="warning">OFF</StatusChip>}
          </div>
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">SUBJECT ({tpl.subject.length}/150)</span>
            <input value={tpl.subject} maxLength={150} onChange={(e) => set({ subject: e.target.value })} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
          {!isStarter && (
            <div className="flex flex-col gap-1">
              <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
                <input type="checkbox" checked={tpl.keepInThread} onChange={(e) => set({ keepInThread: e.target.checked })} />
                Keep in thread (recommended)
              </label>
              {customInThread && (
                <p className={cx('font-body-sm text-body-sm flex items-start gap-1', tpl.keepInThread ? 'text-on-surface-variant' : 'text-bb-status-preparing')}>
                  <Icon name="warning" className="text-base" />
                  {tpl.keepInThread ? `Custom subject is ignored while "Keep in thread" is on; the email is sent as "Re: <thread subject>".` : 'Gmail and Outlook may split this into a new conversation if the subject is different.'}
                </p>
              )}
              {customInThread && (
                <button type="button" onClick={() => set({ subject: email.inThreadSubject, keepInThread: true })} className="self-start font-label-caps text-label-caps text-secondary hover:underline">
                  USE “{email.inThreadSubject}”
                </button>
              )}
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">BODY</span>
            <textarea rows={5} value={tpl.body} onChange={(e) => set({ body: e.target.value })} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none resize-y focus:shadow-focus-ring" />
          </label>
          <div className="flex flex-wrap gap-1">
            {email.placeholders.map((p) => (
              <button key={p} type="button" onClick={() => set({ body: `${tpl.body} {${p}}` })} className="px-2 py-0.5 rounded bg-surface-container-high text-secondary font-data-mono text-data-mono">
                {`{${p}}`}
              </button>
            ))}
          </div>
          {problems[key] && (
            <ul className="font-body-sm text-body-sm text-error">
              {problems[key]!.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}

          <div className="bg-white text-[#0e1220] rounded-lg p-space-md font-body-sm text-body-sm">
            <div className="font-semibold mb-1">Subject: {effectiveSubject}</div>
            <div className="whitespace-pre-wrap">
              Dear {SAMPLE.dealer_name} team,{'\n\n'}
              {fill(tpl.body)}
            </div>
            <div className="text-[#6b7280] text-xs mt-2">
              {isStarter ? '[Amount table + Pay button are added here] ' : ''}
              Questions: {support}
            </div>
          </div>

          <div className="flex flex-wrap justify-between gap-space-sm">
            {email.defaults ? (
              <Button variant="ghost" icon="restart_alt" onClick={() => set(email.defaults![key])}>
                Reset this template
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-space-sm">
              <Button icon="send" disabled={busy} onClick={() => call(`${base}/test`, 'POST', { template: key }, 'Test sent to Mailpit (http://localhost:8025) as a 2-email thread, using the saved templates.')}>
                Send test (2-email thread)
              </Button>
              <Button
                variant="primary"
                icon="save"
                disabled={busy || Object.keys(problems).length > 0 || (!oem && support.trim().length < 3)}
                onClick={() =>
                  call(
                    base,
                    'PUT',
                    oem ? { senderName: senderName.trim() || null, showLogo, templates } : { supportContact: support, refundInitiatedEnabled: refundInitiated, templates },
                    oem ? `${oem.name} email templates saved (versioned and audited).` : 'Default templates saved. New OEMs get these copies.',
                  )
                }
              >
                {oem ? 'Save templates' : 'Save defaults'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
