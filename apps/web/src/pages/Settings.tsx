import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, Icon, PageHeader, StatusChip, cx } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { AccountingRules, type AccountingRulesData } from './AccountingRules';
import { ChargerSkus } from './ChargerSkus';
import { SettlementSettings, type BankHolidayRow, type SettlementRulesData } from './SettlementSettings';
import { EmailSettings, type EmailData } from './EmailSettings';
import { GstCompany, type CompanyData } from './GstCompany';
import { Oems } from './Oems';
import { UsersAccess } from './UsersAccess';
import { AccountEmails } from './AccountEmails';
import { WarrantySettings } from './Warranty';
import { useAuth } from '../lib/auth';

type Data = {
  email: EmailData;
  readSource: { value: string; available: boolean; note: string };
  accounting: AccountingRulesData;
  settlement: SettlementRulesData;
  bankHolidays: BankHolidayRow[];
} & CompanyData & {
  history: { id: string; key: string; oldValue: unknown; newValue: unknown; changedAt: string; changedBy: string | null }[];
};

/**
 * Global settings (BrightBlu Admin). Everything that belongs to one OEM (pricing, invoice numbering,
 * email templates, dealers, SKU selection, OEM users) lives in OEM settings: OEMs → [OEM].
 */
const TABS = [
  { key: 'oems', label: 'OEMs', icon: 'factory', perms: ['settings.oems', 'settings.pricing', 'settings.email_templates', 'settings.dealers', 'settings.users'] },
  { key: 'gst', label: 'Company & GST', icon: 'account_balance', perms: ['settings.company'] },
  { key: 'skus', label: 'Charger SKU master', icon: 'ev_station', perms: ['settings.skus'] },
  { key: 'users', label: 'Users & access', icon: 'manage_accounts', perms: ['settings.users'] },
  { key: 'email', label: 'Default email templates', icon: 'mail', perms: ['settings.email_templates'] },
  { key: 'system', label: 'System', icon: 'database', perms: ['settings.system'] },
] as const;
type Tab = (typeof TABS)[number]['key'];

type ZohoHealthData = {
  mode: 'mock' | 'test' | 'live';
  dc: string;
  checkedAt: string;
  connected: boolean;
  organization: { id: string; name: string; gstin: string | null; currency: string } | null;
  error: { message: string; requestId?: string | null } | null;
};

/** Settings → System: is the Zoho Books login working (Step 6a)? */
function ZohoHealth() {
  const [h, setH] = useState<ZohoHealthData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = () => {
    setBusy(true);
    setError(null);
    api<ZohoHealthData>('/admin/zoho/health')
      .then(setH)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  useEffect(check, []);

  return (
    <Card className="p-space-lg flex flex-col gap-space-sm">
      <div className="flex items-center justify-between gap-space-sm">
        <h2 className="font-headline-sm text-headline-sm text-on-surface">Zoho Books</h2>
        <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={check}>
          Check again
        </Button>
      </div>
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
      {!h ? (
        !error && <p className="font-data-mono text-data-mono text-on-surface-variant">Checking…</p>
      ) : (
        <div className="flex flex-col gap-1 font-body-sm text-body-sm text-on-surface">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone={h.connected ? 'success' : 'danger'}>{h.connected ? 'Connected' : 'Not connected'}</StatusChip>
            <StatusChip tone={h.mode === 'live' ? 'primary' : 'info'}>Mode: {h.mode}</StatusChip>
            <span className="font-data-mono text-data-mono text-on-surface-variant">Data center: {h.dc} • checked {formatDateTime(h.checkedAt)}</span>
          </div>
          {h.organization && (
            <span>
              Organization: <strong>{h.organization.name}</strong> ({h.organization.id}){h.organization.gstin ? ` • GSTIN ${h.organization.gstin}` : ''}
            </span>
          )}
          {h.mode === 'mock' && <span className="text-on-surface-variant">Mock mode: documents are numbered in memory and nothing is sent to Zoho.</span>}
          {h.error && (
            <span className="text-error">
              {h.error.message}
              {h.error.requestId ? ` (request ${h.error.requestId})` : ''}
            </span>
          )}
        </div>
      )}
    </Card>
  );
}

export function Settings() {
  const [params, setParams] = useSearchParams();
  const { can } = useAuth();
  // Each tab needs its own settings permission (Step 5i).
  const tabs = TABS.filter((t) => can(...t.perms));
  const tab: Tab = tabs.some((t) => t.key === params.get('tab')) ? (params.get('tab') as Tab) : (tabs[0]?.key ?? 'oems');
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true });
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<Data>('/settings')
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  if (!data) return <div className="p-space-lg font-data-mono text-data-mono text-on-surface-variant">{error ?? 'Loading settings…'}</div>;

  return (
    <div className="flex flex-col p-space-lg gap-space-lg">
      <PageHeader
        title="Global settings"
        eyebrow={
          <span className="flex items-center gap-1 text-bb-status-preparing">
            <Icon name="admin_panel_settings" className="text-xs" /> ADMIN ONLY • EVERY CHANGE IS VERSIONED AND AUDITED
          </span>
        }
        subtitle="BRIGHTBLU-wide settings. Open an OEM for its pricing, invoice numbering, email templates, dealers, SKUs and users."
      />

      <div className="flex flex-wrap gap-1.5" role="tablist">
        {tabs.map((t) => (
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

      {tab === 'oems' && <Oems />}
      {tab === 'gst' && <GstCompany data={data} onSaved={load} />}
      {tab === 'gst' && <AccountingRules rules={data.accounting} onSaved={load} />}
      {tab === 'gst' && <SettlementSettings rules={data.settlement} holidays={data.bankHolidays} onSaved={load} />}
      {tab === 'skus' && <ChargerSkus />}
      {tab === 'users' && <UsersAccess />}
      {tab === 'email' && (
        <>
          <p className="font-body-sm text-body-sm text-on-surface-variant flex items-center gap-1">
            <Icon name="info" className="text-base" /> These are the starting copies for a new OEM. Emails are always sent with the booking's OEM templates (OEMs → [OEM] → Email templates).
          </p>
          <EmailSettings email={data.email} onSaved={load} />
          <AccountEmails />
        </>
      )}
      {tab === 'system' && <ZohoHealth />}
      {tab === 'system' && <WarrantySettings />}
      {tab === 'system' && (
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

      {(tab === 'gst' || tab === 'email' || tab === 'system') && (
        <Card className="p-space-lg">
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
      )}
    </div>
  );
}
