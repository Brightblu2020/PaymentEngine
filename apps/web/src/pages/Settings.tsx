import { useEffect, useMemo, useState } from 'react';
import { Button, Card, Icon, PageHeader, StatusChip, cx } from '../components/ui';
import { api, ApiError, type Gst } from '../lib/api';
import { DealerMaster } from './DealerMaster';
import { EmailSettings, type EmailData } from './EmailSettings';
import { GstCompany, type CompanyData } from './GstCompany';
import { formatDateTime, formatINR } from '../lib/format';

type TemplateKey = 'PAYMENT_REQUEST_LINK' | 'PAYMENT_REQUEST_QR' | 'PAYMENT_FAILED' | 'RECEIPT' | 'PAYMENT_RECEIVED';
type Template = { subject: string; body: string };
type Data = {
  pricing: { surveyAmountPaise: number; kitAmountPaise: number; gstRate: number; gstMode: 'INCLUSIVE' | 'EXCLUSIVE' };
  invoiceFormat: { format: string; brand: string; client: string; version: number; currentFy: string };
  email: EmailData;
  readSource: { value: string; available: boolean; note: string };
} & CompanyData & {
  history: { id: string; key: string; oldValue: unknown; newValue: unknown; changedAt: string; changedBy: string | null }[];
};

const TABS = [
  { key: 'amounts', label: 'Amounts', icon: 'payments' },
  { key: 'gst', label: 'GST & Company', icon: 'account_balance' },
  { key: 'invoice', label: 'Invoice numbering', icon: 'tag' },
  { key: 'database', label: 'Read source', icon: 'database' },
  { key: 'email', label: 'Email', icon: 'mail' },
  { key: 'dealers', label: 'Dealer master', icon: 'storefront' },
] as const;

const TEMPLATE_LABEL: Record<TemplateKey, string> = {
  PAYMENT_REQUEST_LINK: 'Payment request (link)',
  PAYMENT_REQUEST_QR: 'Payment request (UPI QR)',
  PAYMENT_FAILED: 'Payment failed',
  RECEIPT: 'Receipt (with invoice)',
  PAYMENT_RECEIVED: 'Payment received (invoice follows)',
};

/** Same maths as the API's gstBreakdown. */
function gst(amount: number, rate: number, mode: 'INCLUSIVE' | 'EXCLUSIVE'): Gst {
  if (mode === 'INCLUSIVE') {
    const taxable = Math.round((amount * 100) / (100 + rate));
    return { mode, ratePercent: rate, totalPaise: amount, taxablePaise: taxable, gstPaise: amount - taxable };
  }
  const g = Math.round((amount * rate) / 100);
  return { mode, ratePercent: rate, totalPaise: amount + g, taxablePaise: amount, gstPaise: g };
}

/** Same rules as the API's validateInvoiceFormat. */
function checkFormat(format: string, brand: string, client: string, fy: string) {
  const errors: string[] = [];
  const seq = [...format.matchAll(/\{SEQ:(\d)\}/g)];
  if (seq.length !== 1) errors.push('Needs exactly one {SEQ:n}');
  const n = Number(seq[0]?.[1] ?? 0);
  if (seq.length === 1 && (n < 1 || n > 8)) errors.push('{SEQ:n}: n must be 1-8');
  if (!format.includes('{FY}')) errors.push('Needs {FY} (the sequence restarts every April)');
  const rest = format.replace(/\{(BRAND|CLIENT|FY|SEQ:\d)\}/g, '');
  if (/[{}]/.test(rest)) errors.push('Unknown token');
  else if (!/^[A-Za-z0-9/_-]*$/.test(rest)) errors.push('Fixed text: letters, digits, / - _ only');
  const render = (s: number) => format.replace(/\{(BRAND|CLIENT|FY|SEQ:(\d))\}/g, (_m, t: string, d?: string) => (t === 'BRAND' ? brand : t === 'CLIENT' ? client : t === 'FY' ? fy : String(s).padStart(Number(d), '0')));
  const longest = render(n ? 10 ** n - 1 : 0);
  if (longest.length > 16) errors.push(`Too long: ${longest.length} characters at the highest number (max 16)`);
  return { errors, example: render(1), length: longest.length };
}

export function Settings() {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('amounts');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Editable copies
  const [survey, setSurvey] = useState('');
  const [kit, setKit] = useState('');
  const [rate, setRate] = useState('18');
  const [mode, setMode] = useState<'INCLUSIVE' | 'EXCLUSIVE'>('INCLUSIVE');
  const [format, setFormat] = useState('');
  const [brand, setBrand] = useState('');
  const [client, setClient] = useState('');
  const [support, setSupport] = useState('');
  const [templates, setTemplates] = useState<Record<TemplateKey, Template> | null>(null);
  const [tplKey, setTplKey] = useState<TemplateKey>('PAYMENT_REQUEST_LINK');

  const load = () =>
    api<Data>('/settings')
      .then((d) => {
        setData(d);
        setSurvey(String(d.pricing.surveyAmountPaise / 100));
        setKit(String(d.pricing.kitAmountPaise / 100));
        setRate(String(d.pricing.gstRate));
        setMode(d.pricing.gstMode);
        setFormat(d.invoiceFormat.format);
        setBrand(d.invoiceFormat.brand);
        setClient(d.invoiceFormat.client);
        setSupport(d.email.supportContact);
        setTemplates(d.email.templates as unknown as Record<TemplateKey, Template>);
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  useEffect(() => {
    void load();
  }, []);

  const save = async (path: string, body: unknown, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ changed: string[] }>(path, { method: path.endsWith('/test') ? 'POST' : 'PUT', body: JSON.stringify(body) });
      setMsg({ ok: true, text: r.changed && r.changed.length === 0 ? 'Nothing changed.' : ok });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Save failed' });
    } finally {
      setBusy(false);
    }
  };

  const fmt = useMemo(() => checkFormat(format, brand, client, data?.invoiceFormat.currentFy ?? '26-27'), [format, brand, client, data]);
  const toPaise = (s: string) => Math.round(Number(s) * 100);
  const r = Number(rate);
  const formatHistory = data?.history.filter((h) => h.key === 'invoice_number_format') ?? [];

  if (!data || !templates) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">{msg?.text ?? 'Loading settings…'}</div>;

  const tpl = templates[tplKey];
  const isRequestTpl = tplKey === 'PAYMENT_REQUEST_LINK' || tplKey === 'PAYMENT_REQUEST_QR';
  const sample: Record<string, string> = {
    dealerName: 'Arya Honda Mumbai',
    bookingId: 'HND-2026-0001',
    customerName: 'Neha Kulkarni',
    vehicle: 'Honda Elevate EV',
    stage: 'Site Survey',
    amount: formatINR(data.pricing.surveyAmountPaise),
    taxable: formatINR(gst(data.pricing.surveyAmountPaise, data.pricing.gstRate, data.pricing.gstMode).taxablePaise),
    gst: formatINR(gst(data.pricing.surveyAmountPaise, data.pricing.gstRate, data.pricing.gstMode).gstPaise),
    invoiceNumber: 'BB/HD/26-27/0001',
    reason: 'Payment declined by the bank',
    supportContact: support,
  };
  const fill = (t: string) => t.replace(/\{\{(\w+)\}\}/g, (m, k: string) => sample[k] ?? m);

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="System Settings"
        eyebrow={
          <span className="flex items-center gap-1 text-bb-status-preparing">
            <Icon name="admin_panel_settings" className="text-xs" /> ADMIN ONLY • EVERY CHANGE IS VERSIONED AND AUDITED
          </span>
        }
        subtitle="Amounts, GST, invoice numbering, email templates and data source."
      />

      <div className="flex flex-wrap gap-1.5" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={cx('px-space-md py-2 rounded-full font-label-ui text-label-ui flex items-center gap-1.5', tab === t.key ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface')}
          >
            <Icon name={t.icon} className="text-base" />
            {t.label}
          </button>
        ))}
      </div>

      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}

      {tab === 'amounts' && (
        <Card className="p-space-lg flex flex-col gap-space-md">
          <h2 className="font-headline-sm text-headline-sm text-on-surface">Amounts & GST</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
            {(
              [
                ['Stage 1: Survey amount (₹)', survey, setSurvey],
                ['Stage 2: Installation kit amount (₹)', kit, setKit],
              ] as const
            ).map(([label, v, setV]) => (
              <label key={label} className="bg-surface-container rounded-xl p-space-md flex flex-col gap-1">
                <span className="font-label-ui text-label-ui text-on-surface-variant">{label}</span>
                <span className="flex items-center gap-2">
                  <span className="text-outline">₹</span>
                  <input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ''))} className="w-full bg-surface-container-high text-on-surface font-headline-sm text-headline-sm px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
                </span>
                <span className="font-data-mono text-data-mono text-outline">{mode === 'INCLUSIVE' ? 'This amount already includes GST.' : 'GST is added on top of this amount.'}</span>
              </label>
            ))}
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant">GST: {r}% {mode === 'INCLUSIVE' ? 'included in the amount' : 'added on top'}. Change the rate and mode in the “GST & Company” tab.</p>
          <div className="bg-surface-container-lowest rounded-xl p-space-md grid grid-cols-1 md:grid-cols-2 gap-space-sm">
            {(
              [
                ['Survey', toPaise(survey)],
                ['Installation kit', toPaise(kit)],
              ] as const
            ).map(([l, a]) => {
              const g = gst(a || 0, r || 0, mode);
              return (
                <div key={l} className="font-data-mono text-data-mono text-on-surface">
                  <span className="font-label-caps text-label-caps text-secondary">LIVE PREVIEW • {l.toUpperCase()}</span>
                  <div>
                    {formatINR(g.totalPaise)} = {formatINR(g.taxablePaise)} + {formatINR(g.gstPaise)} GST ({r}%)
                  </div>
                </div>
              );
            })}
          </div>
          <p className="font-body-sm text-body-sm text-bb-status-preparing flex items-center gap-1">
            <Icon name="info" className="text-base" /> Changes apply only to new payment requests. Requests already sent keep their amount.
          </p>
          <div className="flex justify-end">
            <Button variant="primary" icon="save" disabled={busy || !(toPaise(survey) > 0 && toPaise(kit) > 0 && r >= 0 && r <= 28)} onClick={() => save('/settings/pricing', { surveyAmountPaise: toPaise(survey), kitAmountPaise: toPaise(kit) }, 'Amounts saved.')}>
              Save amounts
            </Button>
          </div>
        </Card>
      )}

      {tab === 'invoice' && (
        <Card className="p-space-lg flex flex-col gap-space-md">
          <div className="flex items-center justify-between">
            <h2 className="font-headline-sm text-headline-sm text-on-surface">Invoice number format</h2>
            <StatusChip tone="primary">VERSION {data.invoiceFormat.version}</StatusChip>
          </div>
          <input aria-label="Format" value={format} onChange={(e) => setFormat(e.target.value)} className="w-full bg-surface-container text-secondary font-data-mono text-body-lg px-3 py-2.5 rounded-lg outline-none focus:shadow-focus-ring" />
          <div className="flex flex-wrap gap-1.5">
            {['{BRAND}', '{CLIENT}', '{FY}', '{SEQ:4}', '{SEQ:5}', '/', '-'].map((t) => (
              <button key={t} onClick={() => setFormat((f) => f + t)} className="px-2 py-1 rounded bg-surface-container-high text-on-surface font-data-mono text-data-mono hover:bg-surface-bright">
                + {t}
              </button>
            ))}
            <button onClick={() => setFormat('{BRAND}/{CLIENT}/{FY}/{SEQ:4}')} className="px-2 py-1 rounded text-on-surface-variant font-label-caps text-label-caps hover:text-on-surface">
              RESET TO DEFAULT
            </button>
          </div>
          <div className="grid grid-cols-2 gap-space-sm max-w-md">
            <label className="flex flex-col gap-1">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{'{BRAND}'}</span>
              <input value={brand} onChange={(e) => setBrand(e.target.value.toUpperCase())} className="bg-surface-container text-on-surface font-data-mono px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-caps text-label-caps text-on-surface-variant">{'{CLIENT}'}</span>
              <input value={client} onChange={(e) => setClient(e.target.value.toUpperCase())} className="bg-surface-container text-on-surface font-data-mono px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
            </label>
          </div>
          <div className={cx('rounded-xl p-space-md flex items-center justify-between gap-space-md', fmt.errors.length ? 'bg-bb-status-faulted/15' : 'bg-surface-container-lowest')}>
            <div>
              <span className="font-label-caps text-label-caps text-on-surface-variant">PREVIEW (FY {data.invoiceFormat.currentFy})</span>
              <div className="font-headline-md text-headline-md font-bold text-on-surface font-data-mono">{fmt.example}</div>
            </div>
            <div className="text-right font-data-mono text-data-mono">
              {fmt.errors.length ? fmt.errors.map((e) => <div key={e} className="text-error">{e}</div>) : <span className="text-bb-status-available">Valid • max {fmt.length}/16 characters</span>}
            </div>
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant">A new format applies to new invoices only. Old invoices are never renumbered, and the yearly sequence is not reset when the format changes.</p>
          <div className="flex justify-end">
            <Button variant="primary" icon="save" disabled={busy || fmt.errors.length > 0} onClick={() => save('/settings/invoice-format', { format, brand, client }, 'Invoice number format saved. It applies to new invoices.')}>
              Save format
            </Button>
          </div>
          <div>
            <span className="font-label-caps text-label-caps text-on-surface-variant">CHANGE HISTORY</span>
            {formatHistory.length === 0 ? (
              <p className="font-body-sm text-body-sm text-outline mt-1">Default format, never changed.</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-1">
                {formatHistory.map((h) => (
                  <li key={h.id} className="font-data-mono text-data-mono text-on-surface-variant">
                    {formatDateTime(h.changedAt)} • {String(h.oldValue)} → <span className="text-on-surface">{String(h.newValue)}</span> • {h.changedBy ?? 'System'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {tab === 'database' && (
        <Card className="p-space-lg flex flex-col gap-space-md">
          <h2 className="font-headline-sm text-headline-sm text-on-surface">Read source</h2>
          {(
            [
              ['POSTGRES', 'PostgreSQL (primary)', 'All reads and writes. Currently active.'],
              ['FIREBASE', 'Firebase Firestore (backup)', data.readSource.note],
            ] as const
          ).map(([k, title, text]) => (
            <label key={k} className={cx('rounded-xl p-space-md flex items-start gap-space-sm', data.readSource.value === k ? 'bg-surface-container-high ring-1 ring-bb-border-focus' : 'bg-surface-container opacity-60 cursor-not-allowed')}>
              <input type="radio" name="read-source" checked={data.readSource.value === k} disabled={k === 'FIREBASE' || !data.readSource.available} readOnly className="mt-1" />
              <span>
                <span className="font-label-ui text-label-ui text-on-surface block">{title}</span>
                <span className="font-body-sm text-body-sm text-on-surface-variant">{text}</span>
              </span>
            </label>
          ))}
        </Card>
      )}

      {tab === 'email' && <EmailSettings email={data.email} onSaved={load} />}

      {tab === 'dealers' && <DealerMaster />}
      {tab === 'gst' && <GstCompany data={data} onSaved={load} />}

      <Card className={cx('p-space-lg', tab === 'dealers' && 'hidden')}>
        <span className="font-label-caps text-label-caps text-on-surface-variant">RECENT CHANGES (ALL SETTINGS)</span>
        {data.history.length === 0 ? (
          <p className="font-body-sm text-body-sm text-outline mt-1">No changes yet.</p>
        ) : (
          <ul className="mt-space-sm flex flex-col gap-1">
            {data.history.slice(0, 12).map((h) => (
              <li key={h.id} className="font-data-mono text-data-mono text-on-surface-variant flex flex-wrap gap-x-2">
                <span>{formatDateTime(h.changedAt)}</span>
                <span className="text-secondary">{h.key}</span>
                <span className="truncate max-w-[50ch]">
                  {JSON.stringify(h.oldValue)} → <span className="text-on-surface">{JSON.stringify(h.newValue)}</span>
                </span>
                <span>• {h.changedBy ?? 'System'}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
