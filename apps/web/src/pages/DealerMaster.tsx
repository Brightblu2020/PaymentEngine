import { useCallback, useEffect, useState } from 'react';
import { Dialog, SlideOver } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Pagination, Select, SkeletonRows, StatusChip, Table, Td, Th, Tr, cx } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { INDIAN_STATES } from '../lib/status';

type Dealer = {
  id: string;
  dealerCode: string;
  name: string;
  gstin: string | null;
  emails: string[];
  phone: string | null;
  billingAddress: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  active: boolean;
  bookings: number;
  zohoContactId: string | null;
  zohoSyncStatus: 'NOT_SYNCED' | 'SYNCED' | 'FAILED';
  zohoSyncError: string | null;
  zohoSyncedAt: string | null;
};
const ZOHO_CHIP = { SYNCED: { tone: 'success', text: 'Synced' }, FAILED: { tone: 'danger', text: 'Sync failed' }, NOT_SYNCED: { tone: 'warning', text: 'Not synced' } } as const;
type DealerList = { page: number; total: number; totalPages: number; summary: { active: number; inactive: number }; items: Dealer[] };
type PreviewRow = { rowNumber: number; values: Record<string, string>; action: 'ADD' | 'UPDATE' | 'UNCHANGED' | 'REJECT'; errors: string[] };
type Preview = { summary: { total: number; add: number; update: number; unchanged: number; rejected: number; deactivate: number }; rows: PreviewRow[]; toDeactivate: { dealerCode: string; name: string }[] };
type ImportResult = { importId: string; added: number; updated: number; unchanged: number; deactivated: number; rejected: number };
type ImportHistory = { id: string; oemName: string; fileName: string; added: number; updated: number; deactivated: number; rejected: number; deactivateMissing: boolean; uploadedBy: string; createdAt: string };

const ACTION_TONE = { ADD: 'success', UPDATE: 'info', UNCHANGED: 'muted', REJECT: 'danger' } as const;

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/**
 * OEM settings → Dealers (Admin only). Dealers belong to one OEM: its list, add/edit, activate/deactivate,
 * and the CSV/XLSX upload for that OEM with its history. The same company (GSTIN) under another OEM is a
 * separate dealer row there.
 */
export function DealerMaster({ oem, onImported }: { oem: { id: string; name: string }; onImported?: () => void }) {
  const [list, setList] = useState<DealerList | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<ImportHistory[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [edit, setEdit] = useState<Dealer | 'new' | null>(null);
  const [usersOf, setUsersOf] = useState<Dealer | null>(null);

  // Upload flow
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [deactivateMissing, setDeactivateMissing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ oemId: oem.id, status, page: String(page), ...(q.trim() ? { q: q.trim() } : {}) });
    api<DealerList>(`/dealer-master?${qs}`).then(setList).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    api<{ items: ImportHistory[] }>(`/dealer-master/imports?oemId=${oem.id}`).then((r) => setHistory(r.items)).catch(() => setHistory([]));
  }, [q, status, page, oem]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  /** Links the OEM's active dealers (or one dealer) to their Zoho contacts now; payment requests need it. */
  const syncZoho = async (dealerIds?: string[]) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ total: number; synced: number; failed: number }>(`/oems/${oem.id}/dealers/zoho-sync`, { method: 'POST', body: JSON.stringify(dealerIds ? { dealerIds } : {}) });
      setMsg({ ok: r.failed === 0, text: `Zoho sync: ${r.synced} of ${r.total} dealer(s) synced${r.failed ? `, ${r.failed} failed (see the Zoho column)` : ''}.` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Zoho sync failed' });
    } finally {
      setBusy(false);
    }
  };

  const runPreview = async (f = file, deact = deactivateMissing) => {
    if (!f) return;
    setBusy(true);
    setMsg(null);
    setResult(null);
    try {
      setPreview(await api<Preview>('/dealer-master/import/preview', { method: 'POST', body: JSON.stringify({ oemId: oem.id, fileName: f.name, contentBase64: f.b64, deactivateMissing: deact }) }));
    } catch (e) {
      setPreview(null);
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Could not read the file' });
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api<ImportResult>('/dealer-master/import/commit', { method: 'POST', body: JSON.stringify({ oemId: oem.id, fileName: file.name, contentBase64: file.b64, deactivateMissing }) });
      setResult(r);
      onImported?.();
      setPreview(null);
      setFile(null);
      setConfirmDeactivate(false);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Import failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-space-lg">
      {msg && <div role="status" className={cx('rounded-lg px-space-md py-2 font-body-sm text-body-sm', msg.ok ? 'bg-bb-status-available/15 text-bb-status-available' : 'bg-bb-status-faulted/15 text-error')}>{msg.text}</div>}

      {/* Upload (per OEM) */}
      <Card className="p-space-lg flex flex-col gap-space-md">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <div>
            <h2 className="font-headline-sm text-headline-sm text-on-surface">Upload {oem.name} dealer master</h2>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              1. Download the template → 2. Upload CSV or XLSX → 3. Check the preview → 4. Confirm. dealer_code is {oem.name}'s code. A known code updates that dealer; other rows are added as {oem.name} dealers.
            </p>
          </div>
          <div className="flex gap-space-sm">
            <a href="/api/v1/dealer-master/template.xlsx">
              <Button icon="download">Template (XLSX)</Button>
            </a>
            <a href="/api/v1/dealer-master/template.csv">
              <Button variant="ghost" icon="download">
                CSV
              </Button>
            </a>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-space-md">
          <label className="inline-flex items-center gap-2 cursor-pointer bg-surface-container hover:bg-surface-container-high rounded-lg px-space-md py-2 font-label-ui text-label-ui text-on-surface">
            <Icon name="upload_file" className="text-secondary text-base" />
            {file ? file.name : 'Choose file (.csv or .xlsx)'}
            <input
              type="file"
              accept=".csv,.xlsx"
              className="sr-only"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                if (f.size > 5_000_000) return setMsg({ ok: false, text: 'File is larger than 5 MB' });
                const next = { name: f.name, b64: await toBase64(f) };
                setFile(next);
                await runPreview(next);
              }}
            />
          </label>
          <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
            <input
              type="checkbox"
              checked={deactivateMissing}
              onChange={(e) => {
                setDeactivateMissing(e.target.checked);
                if (file) void runPreview(file, e.target.checked);
              }}
            />
            Deactivate {oem.name} dealers not in this file
          </label>
        </div>

        {result && (
          <div role="status" className="rounded-lg bg-bb-status-available/15 p-space-md flex flex-wrap items-center justify-between gap-space-sm">
            <span className="font-body-sm text-body-sm text-on-surface">
              Import done: <strong>{result.added}</strong> added, <strong>{result.updated}</strong> updated, {result.unchanged} unchanged, <strong>{result.deactivated}</strong> deactivated,{' '}
              <strong className={result.rejected ? 'text-error' : ''}>{result.rejected}</strong> rejected.
            </span>
            {result.rejected > 0 && (
              <a href={`/api/v1/dealer-master/imports/${result.importId}/rejected.csv`}>
                <Button size="sm" icon="download">
                  Rejected rows (CSV)
                </Button>
              </a>
            )}
          </div>
        )}

        {preview && (
          <div className="flex flex-col gap-space-sm">
            <div className="flex flex-wrap gap-space-xs">
              <StatusChip tone="success">{preview.summary.add} to add</StatusChip>
              <StatusChip tone="info">{preview.summary.update} to update</StatusChip>
              <StatusChip tone="muted">{preview.summary.unchanged} unchanged</StatusChip>
              <StatusChip tone="danger">{preview.summary.rejected} rejected</StatusChip>
              {deactivateMissing && <StatusChip tone="warning">{preview.summary.deactivate} to deactivate</StatusChip>}
            </div>
            <div className="max-h-[360px] overflow-y-auto rounded-lg">
              <Table
                head={
                  <>
                    <Th>Row</Th>
                    <Th>Result</Th>
                    <Th>Dealer code</Th>
                    <Th>Name</Th>
                    <Th>GSTIN</Th>
                    <Th>State</Th>
                    <Th>Problems</Th>
                  </>
                }
              >
                {preview.rows.map((r) => (
                  <Tr key={r.rowNumber}>
                    <Td className="font-data-mono text-data-mono">{r.rowNumber}</Td>
                    <Td>
                      <StatusChip tone={ACTION_TONE[r.action]}>{r.action}</StatusChip>
                    </Td>
                    <Td className="font-data-mono text-data-mono">{r.values.dealer_code || '—'}</Td>
                    <Td>{r.values.dealer_name || '—'}</Td>
                    <Td className="font-data-mono text-data-mono">{r.values.gstin || '—'}</Td>
                    <Td>{r.values.state || '—'}</Td>
                    <Td className="font-body-sm text-body-sm text-error">{r.errors.join('; ')}</Td>
                  </Tr>
                ))}
              </Table>
            </div>
            <div className="flex justify-end gap-space-sm">
              <Button
                variant="ghost"
                onClick={() => {
                  setPreview(null);
                  setFile(null);
                }}
              >
                Discard
              </Button>
              <Button variant="primary" icon="task_alt" disabled={busy || preview.summary.add + preview.summary.update + preview.summary.deactivate === 0} onClick={() => (deactivateMissing && preview.summary.deactivate ? setConfirmDeactivate(true) : commit())}>
                Confirm import ({preview.summary.add + preview.summary.update} rows)
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* The OEM's dealers */}
      <Card>
        <CardHeader
          title={`${oem.name} dealers`}
          accent="cyan"
          subtitle={list ? `${list.summary.active} ACTIVE • ${list.summary.inactive} INACTIVE • NEW BOOKING SHOWS ONLY ACTIVE DEALERS` : undefined}
          aside={
            <div className="flex flex-wrap gap-space-sm">
              <Button variant="primary" icon="add" onClick={() => setEdit('new')}>
                Add dealer
              </Button>
              <Button variant="soft" icon="sync" disabled={busy} onClick={() => syncZoho()}>
                Sync with Zoho
              </Button>
              <div className="relative">
                <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-lg pointer-events-none" />
                <input aria-label="Search dealers" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Name, dealer code, GSTIN, city" className="bg-surface-container text-on-surface font-body-sm text-body-sm pl-10 pr-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
              </div>
              <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}>
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Select>
            </div>
          }
        />
        <Table
          head={
            <>
              <Th>Dealer code</Th>
              <Th>Dealer</Th>
              <Th>GSTIN & state</Th>
              <Th>Emails</Th>
              <Th align="right">Bookings</Th>
              <Th>Status</Th>
              <Th>Zoho</Th>
              <Th align="right">Action</Th>
            </>
          }
          empty={list?.items.length === 0 && <EmptyState icon="storefront" title="No dealers match" />}
        >
          {!list ? (
            <SkeletonRows cols={8} rows={4} />
          ) : (
            list.items.map((d) => (
              <Tr key={d.id}>
                <Td className="font-data-mono text-data-mono text-on-surface">{d.dealerCode}</Td>
                <Td>
                  <div className="flex flex-col">
                    <span className="font-label-ui text-label-ui text-on-surface">{d.name}</span>
                    {d.city && <span className="font-data-mono text-data-mono text-on-surface-variant">{d.city}</span>}
                  </div>
                </Td>
                <Td>
                  <div className="flex flex-col">
                    <span className="font-data-mono text-data-mono text-on-surface">{d.gstin ?? '—'}</span>
                    <span className="font-data-mono text-data-mono text-on-surface-variant">{d.state ?? '—'}</span>
                  </div>
                </Td>
                <Td className="font-data-mono text-data-mono text-on-surface-variant max-w-[240px]">{d.emails.join(', ') || '—'}</Td>
                <Td align="right" className="font-data-mono text-data-mono">
                  {d.bookings}
                </Td>
                <Td>
                  <StatusChip tone={d.active ? 'success' : 'muted'}>{d.active ? 'Active' : 'Inactive'}</StatusChip>
                </Td>
                <Td>
                  <div className="flex flex-col gap-0.5 max-w-[220px]">
                    <span className="flex items-center gap-1">
                      <StatusChip tone={ZOHO_CHIP[d.zohoSyncStatus].tone}>{ZOHO_CHIP[d.zohoSyncStatus].text}</StatusChip>
                      {d.zohoSyncStatus !== 'SYNCED' && (
                        <Button size="sm" variant="ghost" icon="sync" disabled={busy} onClick={() => syncZoho([d.id])} aria-label={`Sync ${d.name} with Zoho`}>
                          Retry
                        </Button>
                      )}
                    </span>
                    {d.zohoSyncError && d.zohoSyncStatus === 'FAILED' && <span className="font-body-sm text-body-sm text-error">{d.zohoSyncError}</span>}
                    {d.zohoSyncStatus === 'SYNCED' && d.zohoSyncedAt && <span className="font-data-mono text-data-mono text-outline">{formatDateTime(d.zohoSyncedAt)}</span>}
                  </div>
                </Td>
                <Td align="right">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" icon="edit" onClick={() => setEdit(d)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" icon="group" onClick={() => setUsersOf(d)}>
                      Users
                    </Button>
                    <Button
                      size="sm"
                      variant="soft"
                      onClick={async () => {
                        try {
                          await saveDealer(d, { active: !d.active });
                          setMsg({ ok: true, text: `${d.name} is now ${d.active ? 'inactive' : 'active'}.` });
                          load();
                        } catch (e) {
                          setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed' });
                        }
                      }}
                    >
                      {d.active ? 'Deactivate' : 'Activate'}
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))
          )}
        </Table>
        {list && list.total > 0 && <Pagination page={page} totalPages={list.totalPages} total={list.total} pageSize={20} noun="dealers" onPage={setPage} />}
      </Card>

      {/* History */}
      <Card className="p-space-lg">
        <span className="font-label-caps text-label-caps text-on-surface-variant">UPLOAD HISTORY</span>
        {history.length === 0 ? (
          <p className="font-body-sm text-body-sm text-outline mt-1">No uploads yet.</p>
        ) : (
          <ul className="mt-space-sm flex flex-col gap-1">
            {history.map((h) => (
              <li key={h.id} className="font-data-mono text-data-mono text-on-surface-variant flex flex-wrap items-center gap-x-3">
                <span>{formatDateTime(h.createdAt)}</span>
                <span className="text-on-surface">{h.fileName}</span>
                <span>
                  +{h.added} added • {h.updated} updated • {h.deactivated} deactivated • <span className={h.rejected ? 'text-error' : ''}>{h.rejected} rejected</span>
                </span>
                <span>by {h.uploadedBy}</span>
                {h.rejected > 0 && (
                  <a className="text-secondary hover:underline" href={`/api/v1/dealer-master/imports/${h.id}/rejected.csv`}>
                    rejected rows
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {confirmDeactivate && preview && (
        <Dialog
          title="Deactivate dealers?"
          onClose={() => setConfirmDeactivate(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDeactivate(false)}>
                Back
              </Button>
              <Button variant="primary" disabled={busy} onClick={commit}>
                Import and deactivate {preview.summary.deactivate}
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            These dealers are not in the file and will become inactive. They are never deleted, and their bookings stay as they are. They will no longer appear on New Booking.
          </p>
          <ul className="max-h-48 overflow-y-auto font-data-mono text-data-mono text-on-surface">
            {preview.toDeactivate.map((d) => (
              <li key={d.dealerCode}>
                {d.dealerCode} • {d.name}
              </li>
            ))}
          </ul>
        </Dialog>
      )}

      {usersOf && <DealerUsers oem={oem} dealer={usersOf} onClose={() => setUsersOf(null)} />}

      {edit && (
        <EditDealer
          oem={oem}
          dealer={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={(name) => {
            setEdit(null);
            setMsg({ ok: true, text: `${name} saved. The change is in the audit log.` });
            onImported?.();
            load();
          }}
        />
      )}
    </div>
  );
}

function saveDealer(d: Dealer, patch: Partial<Dealer>) {
  const n = { ...d, ...patch };
  return api(`/dealer-master/${d.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: n.name, gstin: n.gstin ?? '', emails: n.emails, phone: n.phone || null, billingAddress: n.billingAddress ?? '', city: n.city || null, state: n.state ?? '', pincode: n.pincode || null, active: n.active }),
  });
}

const EMPTY: Omit<Dealer, 'id' | 'bookings' | 'zohoContactId' | 'zohoSyncStatus' | 'zohoSyncError' | 'zohoSyncedAt'> = { dealerCode: '', name: '', gstin: '', emails: [], phone: '', billingAddress: '', city: '', state: '', pincode: '', active: true };

/** Add (dealer = null) or edit one of the OEM's dealers. Same checks as the upload: GSTIN must match the state code. */
function EditDealer({ oem, dealer, onClose, onSaved }: { oem: { id: string; name: string }; dealer: Dealer | null; onClose: () => void; onSaved: (name: string) => void }) {
  const start = dealer ?? { ...EMPTY, id: '', bookings: 0 };
  const [d, setD] = useState({ ...start, emailsText: start.emails.join('; ') });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (label: string, key: 'dealerCode' | 'name' | 'gstin' | 'phone' | 'billingAddress' | 'city' | 'pincode' | 'emailsText') => (
    <label className="flex flex-col gap-1">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <input value={(d[key] as string | null) ?? ''} onChange={(e) => setD({ ...d, [key]: e.target.value })} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
    </label>
  );
  const submit = async () => {
    setBusy(true);
    setError(null);
    const emails = d.emailsText.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
    try {
      if (!dealer) {
        await api('/dealer-master', {
          method: 'POST',
          body: JSON.stringify({ oemId: oem.id, dealerCode: d.dealerCode.trim(), name: d.name, gstin: d.gstin ?? '', emails, phone: d.phone || null, billingAddress: d.billingAddress ?? '', city: d.city || null, state: d.state ?? '', pincode: d.pincode || null }),
        });
      } else {
        await saveDealer(dealer, { ...d, emails });
        if (d.dealerCode.trim().toUpperCase() !== dealer.dealerCode) await api(`/oems/${oem.id}/dealers/${dealer.id}`, { method: 'PATCH', body: JSON.stringify({ dealerCode: d.dealerCode.trim() }) });
      }
      onSaved(d.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <SlideOver
      title={dealer ? 'Edit dealer' : `Add ${oem.name} dealer`}
      badge={dealer?.gstin ?? undefined}
      subtitle="Same checks as the upload: GSTIN must match the state code. The dealer code is unique within this OEM."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="save" disabled={busy || !d.dealerCode.trim() || !d.name.trim()} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      {error && <p role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm">{error}</p>}
      {field(`DEALER CODE (${oem.name.toUpperCase()})`, 'dealerCode')}
      {field('DEALER NAME', 'name')}
      {field('GSTIN', 'gstin')}
      {field('EMAILS (SEPARATED BY ;)', 'emailsText')}
      {field('PHONE', 'phone')}
      {field('BILLING ADDRESS', 'billingAddress')}
      <div className="grid grid-cols-3 gap-space-sm">
        {field('CITY', 'city')}
        <label className="flex flex-col gap-1">
          <span className="font-label-caps text-label-caps text-on-surface-variant">STATE</span>
          <select value={d.state ?? ''} onChange={(e) => setD({ ...d, state: e.target.value })} className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none">
            <option value="">Select</option>
            {[...new Set([...INDIAN_STATES, d.state ?? ''].filter(Boolean))].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        {field('PINCODE', 'pincode')}
      </div>
      {dealer && (
        <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface">
          <input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} /> Active (shown on New Booking)
        </label>
      )}
    </SlideOver>
  );
}

type DealerUser = { id: string; email: string; name: string; active: boolean; lastLoginAt: string | null };

/** OEM settings → Dealers → [dealer] → Users: dealer-portal logins for this dealer (BrightBlu Admin only). */
function DealerUsers({ oem, dealer, onClose }: { oem: { id: string; name: string }; dealer: Dealer; onClose: () => void }) {
  const base = `/oems/${oem.id}/dealers/${dealer.id}/users`;
  const [items, setItems] = useState<DealerUser[] | null>(null);
  const [f, setF] = useState({ email: '', name: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<{ items: DealerUser[] }>(base)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [base]);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      load();
      return true;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <SlideOver title={`${dealer.name} users`} badge={dealer.dealerCode} subtitle="Dealer-portal logins: they see only this dealer's bookings, payments and invoices." onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      {msg && <p role="status" className={cx('font-body-sm text-body-sm', msg.ok ? 'text-bb-status-available' : 'text-error')}>{msg.text}</p>}
      {items?.length === 0 && <p className="font-body-sm text-body-sm text-outline">No users yet.</p>}
      <ul className="flex flex-col gap-space-sm">
        {(items ?? []).map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-space-sm bg-surface-container rounded-lg px-space-md py-2">
            <div className="flex flex-col min-w-0">
              <span className="font-label-ui text-label-ui text-on-surface truncate">{u.name}</span>
              <span className="font-data-mono text-data-mono text-on-surface-variant truncate">{u.email}</span>
              <span className="font-data-mono text-data-mono text-outline">Last sign-in: {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</span>
            </div>
            <div className="flex items-center gap-1">
              <StatusChip tone={u.active ? 'success' : 'muted'}>{u.active ? 'Active' : 'Inactive'}</StatusChip>
              <Button size="sm" variant="soft" disabled={busy} onClick={() => run(() => api(`${base}/${u.id}`, { method: 'PATCH', body: JSON.stringify({ active: !u.active }) }), `${u.name} is now ${u.active ? 'inactive' : 'active'}.`)}>
                {u.active ? 'Deactivate' : 'Activate'}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-space-sm pt-space-md">
        <span className="font-label-caps text-label-caps text-on-surface-variant">INVITE A USER</span>
        <input aria-label="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="accounts@dealer.example" className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
        <input aria-label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Name" className="bg-surface-container text-on-surface px-3 py-2 rounded-lg outline-none focus:shadow-focus-ring" />
        <Button
          variant="primary"
          icon="person_add"
          disabled={busy || !f.email.trim() || !f.name.trim()}
          onClick={async () => {
            if (await run(() => api(base, { method: 'POST', body: JSON.stringify({ email: f.email.trim(), name: f.name.trim() }) }), `${f.name.trim()} invited. In test mode they sign in with the test password.`)) setF({ email: '', name: '' });
          }}
        >
          Invite
        </Button>
      </div>
    </SlideOver>
  );
}
