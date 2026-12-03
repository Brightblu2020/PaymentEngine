import { useState } from 'react';
import { Button, Card, Input, cx } from '../components/ui';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';

export type SettlementRulesData = { day0CutoffTime: string; sundayIsSkipDay: boolean; settlementCreditTime: string };
export type BankHolidayRow = { date: string; name: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Settings → Company & GST → Settlements (Step 6e): the T+2 rule's cut-off, Sunday skip and credit time, and the
 * bank holiday list (add, delete, CSV upload). Every change is versioned and audited.
 */
export function SettlementSettings({ rules, holidays, onSaved }: { rules: SettlementRulesData; holidays: BankHolidayRow[]; onSaved: () => Promise<unknown> | void }) {
  const [f, setF] = useState(rules);
  const [h, setH] = useState({ date: '', name: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
      await onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };
  const rulesOk = HHMM.test(f.day0CutoffTime) && HHMM.test(f.settlementCreditTime);
  const upload = (file: File) =>
    run(async () => {
      const r = await api<{ saved: number; added: number; updated: number; errors: { line: number; error: string }[] }>('/settings/bank-holidays/upload', { method: 'POST', body: JSON.stringify({ csv: await file.text() }) });
      return `${r.saved} holiday(s) saved (${r.added} new, ${r.updated} renamed)${r.errors.length ? `; ${r.errors.length} row(s) skipped: ${r.errors.map((e) => `line ${e.line} ${e.error}`).join('; ')}` : ''}.`;
    });

  return (
    <Card className="p-space-lg flex flex-col gap-space-md">
      <div>
        <h2 className="font-headline-sm text-headline-sm text-on-surface">Settlements</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Razorpay settles T+2 working days: Day 0 = the payment date (IST), Day 1 is skipped, money is in the bank on Day 2. Sundays (when on) and bank holidays are not counted.
        </p>
      </div>
      {msg && <p className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-space-md">
        <Input id="stlCutoff" label="Day-0 cut-off (IST, HH:mm)" value={f.day0CutoffTime} onChange={(e) => setF({ ...f, day0CutoffTime: e.target.value })} error={HHMM.test(f.day0CutoffTime) ? undefined : 'Use HH:mm'} />
        <Input id="stlCredit" label="Money in the bank by (IST, HH:mm)" value={f.settlementCreditTime} onChange={(e) => setF({ ...f, settlementCreditTime: e.target.value })} error={HHMM.test(f.settlementCreditTime) ? undefined : 'Use HH:mm'} />
        <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface self-end pb-2">
          <input type="checkbox" checked={f.sundayIsSkipDay} onChange={(e) => setF({ ...f, sundayIsSkipDay: e.target.checked })} />
          Sunday is a skip day
        </label>
      </div>
      <div className="flex justify-end">
        <Button variant="primary" icon="save" disabled={busy || !rulesOk} onClick={() => run(async () => (await api('/settings/settlements', { method: 'PUT', body: JSON.stringify(f) }), 'Settlement rules saved. They apply to new payments.'))}>
          Save settlement rules
        </Button>
      </div>

      <span className="font-label-caps text-label-caps text-on-surface-variant">BANK HOLIDAYS</span>
      <div className="flex flex-wrap items-end gap-space-sm">
        <Input id="hDate" label="Date" type="date" value={h.date} onChange={(e) => setH({ ...h, date: e.target.value })} />
        <Input id="hName" label="Name" value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} placeholder="e.g. Diwali" />
        <Button
          variant="soft"
          icon="add"
          disabled={busy || !h.date || !h.name.trim()}
          onClick={() =>
            run(async () => {
              await api('/settings/bank-holidays', { method: 'POST', body: JSON.stringify({ date: h.date, name: h.name.trim() }) });
              setH({ date: '', name: '' });
              return 'Holiday saved.';
            })
          }
        >
          Add
        </Button>
        <label className="inline-flex items-center gap-2 font-label-ui text-label-ui text-secondary cursor-pointer ml-auto">
          <input
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
              e.target.value = '';
            }}
          />
          Upload CSV (date,name)
        </label>
      </div>
      {holidays.length === 0 ? (
        <p className="font-body-sm text-body-sm text-outline">No bank holidays yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {holidays.map((x) => (
            <li key={x.date} className="flex items-center justify-between rounded-lg bg-surface-container px-space-md py-1.5 font-body-sm text-body-sm text-on-surface">
              <span>
                <span className="font-data-mono text-data-mono">{formatDate(x.date)}</span> · {x.name}
              </span>
              <Button size="sm" variant="ghost" icon="delete" disabled={busy} onClick={() => run(async () => (await api(`/settings/bank-holidays/${x.date}`, { method: 'DELETE' }), `${x.name} removed.`))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
