import { useMemo, useState } from 'react';
import { Button, Card, Icon, StatusChip, cx } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatINR } from '../lib/format';

type Company = { legalName: string; tradeName: string; gstin: string; pan: string; address: string; city: string; pincode: string; stateCode: string; stateName: string; email: string; phone: string; complete: boolean };
type Stage = 'SURVEY' | 'INSTALLATION_KIT';
export type CompanyData = {
  pricing: { surveyAmountPaise: number; kitAmountPaise: number; gstRate: number; gstMode: 'INCLUSIVE' | 'EXCLUSIVE' };
  company: Company;
  gstRules: { sac: Record<Stage, string>; lineDescription: Record<Stage, string>; einvoicingApplicable: boolean; reverseCharge: false };
};

const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan',
  '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
  '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Same derivation as the API: PAN = characters 3-12, state = first 2 digits. */
function derive(gstin: string) {
  const g = gstin.trim().toUpperCase();
  if (!GSTIN.test(g) || !STATES[g.slice(0, 2)]) return null;
  return { pan: g.slice(2, 12), stateCode: g.slice(0, 2), stateName: STATES[g.slice(0, 2)]! };
}

function gst(amount: number, rate: number, mode: 'INCLUSIVE' | 'EXCLUSIVE') {
  if (mode === 'INCLUSIVE') {
    const taxable = Math.round((amount * 100) / (100 + rate));
    return { total: amount, taxable, gst: amount - taxable };
  }
  const g = Math.round((amount * rate) / 100);
  return { total: amount + g, taxable: amount, gst: g };
}

const Field = ({ label, value, onChange, readOnly, error, placeholder }: { label: string; value: string; onChange?: (v: string) => void; readOnly?: boolean; error?: string | null; placeholder?: string }) => (
  <label className="flex flex-col gap-1 min-w-0">
    <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
    <input
      value={value}
      readOnly={readOnly}
      placeholder={placeholder}
      onChange={(e) => onChange?.(e.target.value)}
      className={cx('px-3 py-2 rounded-lg outline-none', readOnly ? 'bg-surface-container-high text-on-surface-variant cursor-not-allowed' : 'bg-surface-container text-on-surface focus:shadow-focus-ring', error && 'ring-2 ring-bb-status-faulted')}
    />
    {error && <span className="font-body-sm text-body-sm text-error">{error}</span>}
  </label>
);

/** Settings > GST & Company (Admin only). */
export function GstCompany({ data, onSaved }: { data: CompanyData; onSaved: () => Promise<unknown> | void }) {
  const [c, setC] = useState(data.company);
  const [rate, setRate] = useState(String(data.pricing.gstRate));
  const [mode, setMode] = useState(data.pricing.gstMode);
  const [sac, setSac] = useState(data.gstRules.sac);
  const [desc, setDesc] = useState(data.gstRules.lineDescription);
  const [irn, setIrn] = useState(data.gstRules.einvoicingApplicable);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const d = useMemo(() => derive(c.gstin), [c.gstin]);
  const gstinError = c.gstin && !d ? 'Enter a valid 15-character GSTIN (first 2 digits = state code)' : null;
  const sacError = (v: string) => (v && !/^\d{4,8}$/.test(v) ? 'SAC/HSN must be 4-8 digits' : null);
  const r = Number(rate);
  const companyOk = !!d && c.legalName.trim().length >= 2 && c.address.trim().length >= 3 && c.city.trim().length >= 2 && /^[1-9]\d{5}$/.test(c.pincode) && /^\S+@\S+\.\S+$/.test(c.email) && c.phone.trim().length >= 6;
  const gstOk = r >= 0 && r <= 28 && /^\d{4,8}$/.test(sac.SURVEY) && /^\d{4,8}$/.test(sac.INSTALLATION_KIT) && desc.SURVEY.trim().length >= 3 && desc.INSTALLATION_KIT.trim().length >= 3;

  const save = async (path: string, body: unknown, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ changed: string[] }>(path, { method: 'PUT', body: JSON.stringify(body) });
      setMsg({ ok: true, text: res.changed.length ? ok : 'Nothing changed.' });
      await onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Save failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-space-lg">
      <div className="rounded-lg bg-bb-status-preparing/10 px-space-md py-2 font-body-sm text-body-sm text-on-surface flex items-center gap-2">
        <Icon name="info" className="text-bb-status-preparing text-base" />
        These details must match the GST settings in Zoho Books. Changes apply to new invoices only.
      </div>
      {!data.company.complete && (
        <div role="alert" className="rounded-lg bg-bb-status-faulted/15 px-space-md py-2 font-body-sm text-body-sm text-error">
          Company GSTIN is not set. Until it is, CGST/SGST vs IGST uses state {data.company.stateName} ({data.company.stateCode}).
        </div>
      )}
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}

      <Card className="p-space-lg flex flex-col gap-space-md">
        <h2 className="font-headline-sm text-headline-sm text-on-surface">Company details</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
          <Field label="LEGAL NAME" value={c.legalName} onChange={(v) => setC({ ...c, legalName: v })} />
          <Field label="TRADE NAME" value={c.tradeName} onChange={(v) => setC({ ...c, tradeName: v })} />
          <Field label="GSTIN" value={c.gstin} onChange={(v) => setC({ ...c, gstin: v.toUpperCase().replace(/\s/g, '') })} error={gstinError} placeholder="e.g. 27ABCDE1234F1Z5" />
          <Field label="PAN (FROM GSTIN)" value={d?.pan ?? ''} readOnly />
          <Field label="REGISTERED ADDRESS" value={c.address} onChange={(v) => setC({ ...c, address: v })} />
          <div className="grid grid-cols-2 gap-space-sm">
            <Field label="CITY" value={c.city} onChange={(v) => setC({ ...c, city: v })} />
            <Field label="PINCODE" value={c.pincode} onChange={(v) => setC({ ...c, pincode: v.replace(/\D/g, '').slice(0, 6) })} />
          </div>
          <Field label="STATE (FROM GSTIN)" value={d ? `${d.stateName} (${d.stateCode})` : `${data.company.stateName} (${data.company.stateCode}) — current`} readOnly />
          <div className="grid grid-cols-2 gap-space-sm">
            <Field label="CONTACT EMAIL" value={c.email} onChange={(v) => setC({ ...c, email: v })} />
            <Field label="CONTACT PHONE" value={c.phone} onChange={(v) => setC({ ...c, phone: v })} />
          </div>
        </div>
        <div className="flex justify-end">
          <Button
            variant="primary"
            icon="save"
            disabled={busy || !companyOk}
            onClick={() => save('/settings/company', { legalName: c.legalName, tradeName: c.tradeName, gstin: c.gstin, address: c.address, city: c.city, pincode: c.pincode, email: c.email, phone: c.phone }, 'Company details saved.')}
          >
            Save company details
          </Button>
        </div>
      </Card>

      <Card className="p-space-lg flex flex-col gap-space-md">
        <h2 className="font-headline-sm text-headline-sm text-on-surface">GST rules</h2>
        <div className="flex flex-wrap items-end gap-space-md">
          <label className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">GST RATE (%)</span>
            <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} className="w-28 bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
          </label>
          <div className="flex flex-col gap-1">
            <span className="font-label-caps text-label-caps text-on-surface-variant">GST MODE</span>
            <div className="flex bg-surface-container-lowest p-1 rounded-lg">
              {(['INCLUSIVE', 'EXCLUSIVE'] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} aria-pressed={mode === m} className={cx('px-space-md py-1.5 rounded font-label-ui text-label-ui', mode === m ? 'bg-primary-container text-on-primary-container' : 'text-on-surface-variant')}>
                  {m === 'INCLUSIVE' ? 'GST included (default)' : 'GST on top'}
                </button>
              ))}
            </div>
          </div>
          <StatusChip tone="muted">REVERSE CHARGE: NO</StatusChip>
        </div>
        <div className="bg-surface-container-lowest rounded-xl p-space-md grid grid-cols-1 md:grid-cols-2 gap-space-sm">
          {(
            [
              ['Survey', data.pricing.surveyAmountPaise],
              ['Installation kit', data.pricing.kitAmountPaise],
            ] as const
          ).map(([l, a]) => {
            const g = gst(a, r || 0, mode);
            const intra = `CGST ${(r / 2).toFixed(1)}% ${formatINR(Math.floor(g.gst / 2))} + SGST ${(r / 2).toFixed(1)}% ${formatINR(g.gst - Math.floor(g.gst / 2))}`;
            return (
              <div key={l} className="font-data-mono text-data-mono text-on-surface">
                <span className="font-label-caps text-label-caps text-secondary">LIVE PREVIEW • {l.toUpperCase()}</span>
                <div>
                  {formatINR(g.total)} = {formatINR(g.taxable)} + {formatINR(g.gst)} GST
                </div>
                <div className="text-on-surface-variant">Same state: {intra}</div>
                <div className="text-on-surface-variant">Other state: IGST {r}% {formatINR(g.gst)}</div>
              </div>
            );
          })}
        </div>
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Place of supply = dealer’s state, from the first 2 digits of the dealer’s GSTIN. Same state as the company ({d?.stateName ?? data.company.stateName}) → CGST + SGST (rate split in half); otherwise IGST.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
          {(['SURVEY', 'INSTALLATION_KIT'] as const).map((st) => (
            <div key={st} className="bg-surface-container rounded-xl p-space-md flex flex-col gap-space-sm">
              <span className="font-label-ui text-label-ui text-on-surface">{st === 'SURVEY' ? 'Stage 1: Survey' : 'Stage 2: Installation Kit'}</span>
              <Field label="SAC / HSN CODE" value={sac[st]} onChange={(v) => setSac({ ...sac, [st]: v.replace(/\D/g, '').slice(0, 8) })} error={sacError(sac[st])} placeholder="4-8 digits" />
              <Field label="INVOICE LINE DESCRIPTION" value={desc[st]} onChange={(v) => setDesc({ ...desc, [st]: v })} />
            </div>
          ))}
        </div>
        <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
          <input type="checkbox" checked={irn} onChange={(e) => setIrn(e.target.checked)} />
          E-invoicing (IRN) applicable <span className="text-outline">(stored only; handled through Zoho in Step 4)</span>
        </label>
        <div className="flex justify-end">
          <Button variant="primary" icon="save" disabled={busy || !gstOk} onClick={() => save('/settings/gst', { gstRate: r, gstMode: mode, sac, lineDescription: desc, einvoicingApplicable: irn }, 'GST rules saved. They apply to new requests and invoices.')}>
            Save GST rules
          </Button>
        </div>
      </Card>
    </div>
  );
}
