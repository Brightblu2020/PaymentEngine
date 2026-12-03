import { useEffect, useState } from 'react';
import { Button, Card, Input, Select, cx } from '../components/ui';
import { api } from '../lib/api';
import { useOem } from '../lib/oem';

type Stage = 'SURVEY' | 'INSTALLATION_KIT';
export type AccountingRulesData = {
  quoteValidityDays: number | null;
  invoiceDateRule: 'PAYMENT_DATE_IST';
  postRazorpayFeesToZoho: boolean;
  salesReturnOnRefund: Record<string, Partial<Record<Stage, boolean>>>;
  zohoTaxIntraId: string | null;
  zohoTaxInterId: string | null;
  zohoDepositAccountId: string | null;
  zohoFeeExpenseAccountId: string | null;
  zohoFeePaidThroughAccountId: string | null;
};
type ZohoTax = { id: string; name: string; percentage: number; isGroup: boolean };
type ZohoAccount = { id: string; name: string; type: string };

/**
 * Settings → Company & GST → Accounting rules (Step 6a). Open accounts-team questions, each with a safe
 * default, plus the Zoho tax mapping. Saved as one versioned, audited setting.
 */
export function AccountingRules({ rules, onSaved }: { rules: AccountingRulesData; onSaved: () => Promise<unknown> | void }) {
  const { oems } = useOem();
  const [f, setF] = useState(rules);
  const [validity, setValidity] = useState(rules.quoteValidityDays == null ? '' : String(rules.quoteValidityDays));
  const [taxes, setTaxes] = useState<ZohoTax[] | null>(null);
  const [taxError, setTaxError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<ZohoAccount[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ taxes: ZohoTax[] }>('/admin/zoho/taxes')
      .then((r) => setTaxes(r.taxes))
      .catch((e: Error) => setTaxError(e.message));
    api<{ accounts: ZohoAccount[] }>('/admin/zoho/accounts')
      .then((r) => setAccounts(r.accounts))
      .catch(() => setAccounts([]));
  }, []);

  const days = validity.trim() === '' ? null : Number(validity);
  const validityError = days != null && (!Number.isInteger(days) || days < 1 || days > 365) ? 'Whole days, 1 to 365 (empty = no expiry)' : null;
  const salesReturn = (oemId: string, stage: Stage) => f.salesReturnOnRefund[oemId]?.[stage] ?? true;
  const setSalesReturn = (oemId: string, stage: Stage, on: boolean) =>
    setF({ ...f, salesReturnOnRefund: { ...f.salesReturnOnRefund, [oemId]: { ...f.salesReturnOnRefund[oemId], [stage]: on } } });

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api('/settings/accounting', { method: 'PUT', body: JSON.stringify({ ...f, quoteValidityDays: days, zohoDepositAccountId: f.zohoDepositAccountId?.trim() || null, zohoFeeExpenseAccountId: f.zohoFeeExpenseAccountId?.trim() || null, zohoFeePaidThroughAccountId: f.zohoFeePaidThroughAccountId?.trim() || null }) });
      setMsg({ ok: true, text: 'Accounting rules saved. They apply to new documents only.' });
      await onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  const taxSelect = (id: string, label: string, value: string | null, onChange: (v: string | null) => void) => (
    <Select id={id} label={label} value={value ?? ''} disabled={!taxes} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Not set</option>
      {value && taxes && !taxes.some((t) => t.id === value) && <option value={value}>{value} (not found in Zoho)</option>}
      {(taxes ?? []).map((t) => (
        <option key={t.id} value={t.id}>
          {t.name} ({t.percentage}%{t.isGroup ? ', group' : ''})
        </option>
      ))}
    </Select>
  );

  return (
    <Card className="p-space-lg flex flex-col gap-space-md">
      <div>
        <h2 className="font-headline-sm text-headline-sm text-on-surface">Accounting rules</h2>
        <p className="font-body-sm text-body-sm text-on-surface-variant">Zoho Books quotes, tax invoices and refund documents follow these rules. Every change is versioned and audited.</p>
      </div>
      {msg && <p className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}

      <span className="font-label-caps text-label-caps text-on-surface-variant">ZOHO GST TAXES</span>
      {taxError && <p className="font-body-sm text-body-sm text-error">Could not load Zoho taxes: {taxError}</p>}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
        {taxSelect('accTaxIntra', 'Dealer in our state (CGST + SGST)', f.zohoTaxIntraId, (v) => setF({ ...f, zohoTaxIntraId: v }))}
        {taxSelect('accTaxInter', 'Dealer in another state (IGST)', f.zohoTaxInterId, (v) => setF({ ...f, zohoTaxInterId: v }))}
      </div>

      <span className="font-label-caps text-label-caps text-on-surface-variant">DOCUMENTS</span>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
        <Input id="accValidity" label="Quote validity (days)" inputMode="numeric" value={validity} onChange={(e) => setValidity(e.target.value)} placeholder="Empty = no expiry date" error={validityError ?? undefined} />
        <Select id="accInvoiceDate" label="Tax invoice date" value={f.invoiceDateRule} disabled>
          <option value="PAYMENT_DATE_IST">Payment date (IST)</option>
        </Select>
        <Select id="accDeposit" label="Zoho deposit account for Razorpay (needed for refund entries)" value={f.zohoDepositAccountId ?? ''} disabled={!accounts} onChange={(e) => setF({ ...f, zohoDepositAccountId: e.target.value || null })}>
          <option value="">Not set (payments go to Zoho's default; refunds cannot be recorded)</option>
          {f.zohoDepositAccountId && accounts && !accounts.some((a) => a.id === f.zohoDepositAccountId) && <option value={f.zohoDepositAccountId}>{f.zohoDepositAccountId} (not found in Zoho)</option>}
          {(accounts ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.type.replace('_', ' ')})
            </option>
          ))}
        </Select>
        <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface self-end pb-2">
          <input type="checkbox" checked={f.postRazorpayFeesToZoho} onChange={(e) => setF({ ...f, postRazorpayFeesToZoho: e.target.checked })} />
          Post Razorpay fees to Zoho <span className="text-outline">(off = report only)</span>
        </label>
        {f.postRazorpayFeesToZoho && (
          <>
            <Input id="accFeeAccount" label="Zoho expense account ID for Razorpay fees" value={f.zohoFeeExpenseAccountId ?? ''} onChange={(e) => setF({ ...f, zohoFeeExpenseAccountId: e.target.value })} placeholder="Required to post fees" />
            <Input id="accFeePaidThrough" label="Zoho paid-through account ID" value={f.zohoFeePaidThroughAccountId ?? ''} onChange={(e) => setF({ ...f, zohoFeePaidThroughAccountId: e.target.value })} placeholder="e.g. the Razorpay clearing account" />
          </>
        )}
      </div>

      <span className="font-label-caps text-label-caps text-on-surface-variant">SALES RETURN ON REFUND (PER OEM AND STAGE)</span>
      <div className="flex flex-col gap-1">
        {oems.map((o) => (
          <div key={o.id} className="flex flex-wrap items-center gap-space-md rounded-lg bg-surface-container px-space-md py-2 font-body-sm text-body-sm text-on-surface">
            <span className="min-w-[160px] font-label-ui text-label-ui">{o.name}</span>
            {(['SURVEY', 'INSTALLATION_KIT'] as const).map((st) => (
              <label key={st} className="inline-flex items-center gap-2">
                <input type="checkbox" checked={salesReturn(o.id, st)} onChange={(e) => setSalesReturn(o.id, st, e.target.checked)} />
                {st === 'SURVEY' ? 'Survey' : 'Installation Kit'}
              </label>
            ))}
          </div>
        ))}
        <p className="font-body-sm text-body-sm text-outline">On by default. Off = only a credit note is created for that stage's refunds.</p>
      </div>

      <div className="flex justify-end">
        <Button variant="primary" icon="save" disabled={busy || !!validityError} onClick={save}>
          Save accounting rules
        </Button>
      </div>
    </Card>
  );
}
