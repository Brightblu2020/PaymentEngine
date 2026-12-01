import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChargerCard } from '../components/charger';
import { Dialog, SlideOver } from '../components/payments';
import { Button, Card, CardHeader, EmptyState, Icon, Input, Select, StatusChip, Table, Td, Th, Tr } from '../components/ui';
import { api, ApiError, connectorsLabel, warrantyLabel, type ChargerSku, type Connector } from '../lib/api';
import { formatDateTime } from '../lib/format';

type Options = { chargerTypes: string[]; connectorStandards: string[]; connectorTypes: string[] };
type Form = { skuCode: string; modelName: string; chargerType: string; warrantyPeriodDays: string; connectors: Connector[]; warrantyInclusions: string[]; warrantyExclusions: string[] };
type Errors = Partial<Record<keyof Form | 'connectorRows' | 'inclusionRows' | 'exclusionRows' | 'general', string>>;

const EMPTY: Form = { skuCode: '', modelName: '', chargerType: '', warrantyPeriodDays: '365', connectors: [{ standard: '', type: '' }], warrantyInclusions: [], warrantyExclusions: [] };
const SKU_CODE_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

const move = <T,>(xs: T[], i: number, d: -1 | 1) => {
  const j = i + d;
  if (j < 0 || j >= xs.length) return xs;
  const next = [...xs];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

/** Same rules as the API mapper (charger-sku.mapper.ts). */
function validate(f: Form, isNew: boolean): Errors {
  const e: Errors = {};
  const code = f.skuCode.trim().toUpperCase();
  if (isNew) {
    if (!code) e.skuCode = 'Required';
    else if (!SKU_CODE_RE.test(code)) e.skuCode = 'Upper-case letters, digits and hyphens only (e.g. J07SBB-W)';
  }
  if (!f.modelName.trim()) e.modelName = 'Required';
  if (!f.chargerType.trim()) e.chargerType = 'Required';
  const days = Number(f.warrantyPeriodDays);
  if (!/^\d+$/.test(f.warrantyPeriodDays.trim()) || !(days > 0)) e.warrantyPeriodDays = 'Enter whole days, more than 0';
  if (f.connectors.length === 0) e.connectorRows = 'Add at least one connector';
  else if (f.connectors.some((c) => !c.standard.trim() || !c.type.trim())) e.connectorRows = 'Fill both standard and type on every connector row';
  const lines = (xs: string[]) => (xs.some((x) => !x.trim()) ? 'Empty lines are not allowed' : xs.some((x) => x.trim().length > 300) ? 'Max 300 characters per line' : undefined);
  const inc = lines(f.warrantyInclusions);
  const exc = lines(f.warrantyExclusions);
  if (inc) e.inclusionRows = inc;
  if (exc) e.exclusionRows = exc;
  return e;
}

function ListEditor({ label, items, onChange, error, placeholder }: { label: string; items: string[]; onChange: (xs: string[]) => void; error?: string; placeholder: string }) {
  return (
    <div className="flex flex-col gap-space-xs">
      <div className="flex items-center justify-between">
        <span className="font-label-ui text-label-ui text-on-surface-variant">
          {label} ({items.length})
        </span>
        <Button size="sm" variant="ghost" icon="add" onClick={() => onChange([...items, ''])}>
          Add line
        </Button>
      </div>
      {items.length === 0 && <p className="font-body-sm text-body-sm text-outline">No lines yet.</p>}
      {items.map((x, i) => (
        <div key={i} className="flex items-center gap-1">
          <span className="w-6 text-right font-data-mono text-data-mono text-outline">{i + 1}.</span>
          <input
            aria-label={`${label} line ${i + 1}`}
            value={x}
            maxLength={300}
            placeholder={placeholder}
            onChange={(e) => onChange(items.map((y, k) => (k === i ? e.target.value : y)))}
            className="flex-1 min-w-0 bg-surface-container-lowest rounded-lg px-3 py-2 font-body-sm text-body-sm text-on-surface outline-none focus:ring-2 focus:ring-primary"
          />
          <Button size="sm" variant="ghost" icon="arrow_upward" aria-label="Move up" disabled={i === 0} onClick={() => onChange(move(items, i, -1))} />
          <Button size="sm" variant="ghost" icon="arrow_downward" aria-label="Move down" disabled={i === items.length - 1} onClick={() => onChange(move(items, i, 1))} />
          <Button size="sm" variant="ghost" icon="delete" aria-label="Delete line" onClick={() => onChange(items.filter((_, k) => k !== i))} />
        </div>
      ))}
      {error && <p className="font-body-sm text-body-sm text-error">{error}</p>}
    </div>
  );
}

/** Settings → Charger SKUs (Admin). Same fields as Firestore charger_master_data (modelCode = SKU code). */
export function ChargerSkus() {
  const [items, setItems] = useState<ChargerSku[] | null>(null);
  const [options, setOptions] = useState<Options>({ chargerTypes: [], connectorStandards: [], connectorTypes: [] });
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState<'' | 'true' | 'false'>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<ChargerSku | 'new' | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [submitted, setSubmitted] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ChargerSku | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(typeFilter ? { chargerType: typeFilter } : {}), ...(activeFilter ? { active: activeFilter } : {}) });
    api<{ items: ChargerSku[] }>(`/charger-skus${qs.toString() ? `?${qs}` : ''}`)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
    api<Options>('/charger-skus/options')
      .then(setOptions)
      .catch(() => undefined);
  }, [q, typeFilter, activeFilter]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const isNew = editing === 'new';
  const set = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    if (submitted) setErrors(validate(next, isNew));
  };
  const open = (s: ChargerSku | 'new') => {
    setEditing(s);
    setErrors({});
    setSubmitted(false);
    setForm(
      s === 'new'
        ? EMPTY
        : { skuCode: s.skuCode, modelName: s.modelName, chargerType: s.chargerType, warrantyPeriodDays: String(s.warrantyPeriodDays), connectors: s.connectors.map((c) => ({ ...c })), warrantyInclusions: [...s.warrantyInclusions], warrantyExclusions: [...s.warrantyExclusions] },
    );
  };

  const save = async () => {
    setSubmitted(true);
    const v = validate(form, isNew);
    setErrors(v);
    if (Object.keys(v).length) return;
    setBusy(true);
    try {
      const body = {
        modelName: form.modelName.trim(),
        chargerType: form.chargerType.trim(),
        warrantyPeriodDays: Number(form.warrantyPeriodDays),
        connectors: form.connectors.map((c) => ({ standard: c.standard.trim(), type: c.type.trim() })),
        warrantyInclusions: form.warrantyInclusions.map((x) => x.trim()),
        warrantyExclusions: form.warrantyExclusions.map((x) => x.trim()),
      };
      if (isNew) await api('/charger-skus', { method: 'POST', body: JSON.stringify({ skuCode: form.skuCode.trim().toUpperCase(), ...body }) });
      else if (editing) await api(`/charger-skus/${editing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setMsg({ ok: true, text: `SKU ${isNew ? form.skuCode.trim().toUpperCase() : (editing as ChargerSku).skuCode} saved.` });
      setEditing(null);
      load();
    } catch (ex) {
      if (ex instanceof ApiError && ex.code === 'DUPLICATE_SKU') setErrors({ skuCode: ex.message });
      else setErrors({ general: ex instanceof Error ? ex.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      load();
    } catch (ex) {
      setMsg({ ok: false, text: ex instanceof Error ? ex.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  const preview = useMemo(
    () => ({
      id: 'preview',
      active: true,
      modelCode: form.skuCode.trim().toUpperCase(),
      modelName: form.modelName.trim(),
      chargerType: form.chargerType.trim(),
      warrantyPeriodInDays: Number(form.warrantyPeriodDays) || 0,
      connectors: form.connectors,
      warrantyDetails: { inclusions: form.warrantyInclusions.filter((x) => x.trim()), exclusions: form.warrantyExclusions.filter((x) => x.trim()) },
    }),
    [form],
  );
  const days = Number(form.warrantyPeriodDays);

  return (
    <Card>
      <CardHeader
        title="Charger SKUs"
        subtitle="SAME FIELDS AS FIRESTORE CHARGER_MASTER_DATA • MODELCODE = SKU CODE • EVERY CHANGE IS AUDITED"
        accent="cyan"
        aside={
          <Button variant="primary" icon="add" onClick={() => open('new')}>
            Add SKU
          </Button>
        }
      />
      <div className="px-space-lg pt-space-md grid grid-cols-1 md:grid-cols-3 gap-space-sm">
        <Input id="skuSearch" label="Search" icon="search" placeholder="SKU code, model name or type" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select id="skuType" label="Charger type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">All types</option>
          {options.chargerTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </Select>
        <Select id="skuActive" label="Status" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value as typeof activeFilter)}>
          <option value="">Active and inactive</option>
          <option value="true">Active only</option>
          <option value="false">Inactive only</option>
        </Select>
      </div>
      {msg && <p className={`px-space-lg pt-space-sm font-body-sm text-body-sm ${msg.ok ? 'text-bb-status-available' : 'text-error'}`}>{msg.text}</p>}
      <Table
        head={
          <>
            <Th>SKU code</Th>
            <Th>Model name</Th>
            <Th>Type</Th>
            <Th>Connectors</Th>
            <Th>Warranty</Th>
            <Th align="right">Incl. / Excl.</Th>
            <Th>Status</Th>
            <Th>Last updated</Th>
            <Th align="right">Actions</Th>
          </>
        }
        empty={items?.length === 0 && <EmptyState icon="ev_station" title="No charger SKUs match">Add one, or clear the filters.</EmptyState>}
      >
        {(items ?? []).map((s) => (
          <Tr key={s.id}>
            <Td className="font-data-mono text-data-mono text-on-surface whitespace-nowrap">{s.skuCode}</Td>
            <Td className="font-medium text-on-surface">{s.modelName}</Td>
            <Td className="font-data-mono text-data-mono">{s.chargerType}</Td>
            <Td className="font-body-sm text-body-sm">{connectorsLabel(s.connectors)}</Td>
            <Td className="font-data-mono text-data-mono whitespace-nowrap">{warrantyLabel(s.warrantyPeriodDays)}</Td>
            <Td align="right" className="font-data-mono text-data-mono">
              {s.warrantyInclusions.length} / {s.warrantyExclusions.length}
            </Td>
            <Td>
              <StatusChip tone={s.active ? 'success' : 'muted'}>{s.active ? 'Active' : 'Inactive'}</StatusChip>
            </Td>
            <Td className="font-data-mono text-data-mono text-on-surface-variant whitespace-nowrap">{formatDateTime(s.updatedAt)}</Td>
            <Td align="right" className="whitespace-nowrap">
              <Button size="sm" variant="ghost" icon="edit" disabled={busy} onClick={() => open(s)}>
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={s.active ? 'block' : 'check_circle'}
                disabled={busy}
                onClick={() => act(() => api(`/charger-skus/${s.id}`, { method: 'PATCH', body: JSON.stringify({ active: !s.active }) }), `${s.skuCode} ${s.active ? 'deactivated. Existing bookings keep it; New Booking no longer shows it.' : 'activated.'}`)}
              >
                {s.active ? 'Deactivate' : 'Activate'}
              </Button>
              {(s.bookingCount ?? 0) === 0 && (
                <Button size="sm" variant="ghost" icon="delete" disabled={busy} onClick={() => setConfirmDelete(s)}>
                  Delete
                </Button>
              )}
            </Td>
          </Tr>
        ))}
      </Table>

      {editing && (
        <SlideOver
          title={isNew ? 'Add charger SKU' : `Edit ${(editing as ChargerSku).skuCode}`}
          subtitle="Same fields as charger_master_data. The SKU code cannot change after creation."
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button variant="primary" icon="save" disabled={busy} onClick={save}>
                Save SKU
              </Button>
            </>
          }
        >
          <datalist id="sku-charger-types">{options.chargerTypes.map((t) => <option key={t} value={t} />)}</datalist>
          <datalist id="sku-connector-standards">{options.connectorStandards.map((t) => <option key={t} value={t} />)}</datalist>
          <datalist id="sku-connector-types">{options.connectorTypes.map((t) => <option key={t} value={t} />)}</datalist>
          <div className="flex flex-col gap-space-md">
            {errors.general && <p className="font-body-sm text-body-sm text-error">{errors.general}</p>}
            <Input id="skuCode" label="SKU code (modelCode)" required readOnly={!isNew} value={form.skuCode} onChange={(e) => set({ skuCode: e.target.value.toUpperCase() })} error={errors.skuCode} placeholder="e.g. J07SBB-W" />
            {!isNew && <p className="-mt-space-sm font-body-sm text-body-sm text-outline">Read-only: bookings refer to this code.</p>}
            <Input id="skuModelName" label="Model name" required value={form.modelName} onChange={(e) => set({ modelName: e.target.value })} error={errors.modelName} />
            <Input id="skuChargerType" label="Charger type" required list="sku-charger-types" value={form.chargerType} onChange={(e) => set({ chargerType: e.target.value })} error={errors.chargerType} placeholder="Pick or type a new one, e.g. JOLTHOME" />
            <div>
              <Input id="skuWarranty" label="Warranty period (days)" required inputMode="numeric" value={form.warrantyPeriodDays} onChange={(e) => set({ warrantyPeriodDays: e.target.value })} error={errors.warrantyPeriodDays} />
              {days > 0 && <p className="mt-1 font-body-sm text-body-sm text-outline">{warrantyLabel(days)}</p>}
            </div>

            <div className="flex flex-col gap-space-xs">
              <div className="flex items-center justify-between">
                <span className="font-label-ui text-label-ui text-on-surface-variant">
                  Connectors<span className="text-bb-blue-bright"> *</span>
                </span>
                <Button size="sm" variant="ghost" icon="add" onClick={() => set({ connectors: [...form.connectors, { standard: '', type: '' }] })}>
                  Add connector
                </Button>
              </div>
              {form.connectors.map((c, i) => (
                <div key={i} className="flex items-end gap-1">
                  <span className="w-6 pb-2.5 text-right font-data-mono text-data-mono text-outline">{i + 1}.</span>
                  <div className="flex-1 min-w-0">
                    <Input id={`skuConnStd${i}`} label="Standard" list="sku-connector-standards" value={c.standard} placeholder="Type 2" onChange={(e) => set({ connectors: form.connectors.map((x, k) => (k === i ? { ...x, standard: e.target.value } : x)) })} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <Input id={`skuConnType${i}`} label="Type" list="sku-connector-types" value={c.type} placeholder="Socket" onChange={(e) => set({ connectors: form.connectors.map((x, k) => (k === i ? { ...x, type: e.target.value } : x)) })} />
                  </div>
                  <Button size="sm" variant="ghost" icon="arrow_upward" aria-label="Move up" disabled={i === 0} onClick={() => set({ connectors: move(form.connectors, i, -1) })} />
                  <Button size="sm" variant="ghost" icon="arrow_downward" aria-label="Move down" disabled={i === form.connectors.length - 1} onClick={() => set({ connectors: move(form.connectors, i, 1) })} />
                  <Button size="sm" variant="ghost" icon="delete" aria-label="Remove connector" disabled={form.connectors.length === 1} onClick={() => set({ connectors: form.connectors.filter((_, k) => k !== i) })} />
                </div>
              ))}
              {errors.connectorRows && <p className="font-body-sm text-body-sm text-error">{errors.connectorRows}</p>}
            </div>

            <ListEditor label="Warranty inclusions" placeholder="e.g. Parts" items={form.warrantyInclusions} onChange={(xs) => set({ warrantyInclusions: xs })} error={errors.inclusionRows} />
            <ListEditor label="Warranty exclusions" placeholder="e.g. Physical damage" items={form.warrantyExclusions} onChange={(xs) => set({ warrantyExclusions: xs })} error={errors.exclusionRows} />

            <div className="flex flex-col gap-space-xs">
              <span className="flex items-center gap-1 font-label-caps text-label-caps text-on-surface-variant">
                <Icon name="visibility" className="text-sm" /> PREVIEW ON THE BOOKING
              </span>
              <ChargerCard sku={preview} />
            </div>
          </div>
        </SlideOver>
      )}

      {confirmDelete && (
        <Dialog
          title={`Delete ${confirmDelete.skuCode}?`}
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon="delete"
                disabled={busy}
                onClick={() => {
                  const s = confirmDelete;
                  setConfirmDelete(null);
                  void act(() => api(`/charger-skus/${s.id}`, { method: 'DELETE' }), `${s.skuCode} deleted.`);
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p className="font-body-sm text-body-sm text-on-surface">No booking uses this SKU, so it can be deleted. This is saved in the audit log.</p>
        </Dialog>
      )}
    </Card>
  );
}
