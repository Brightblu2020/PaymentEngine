import { useState } from 'react';
import { connectorsLabel, warrantyLabel, type BookingSku } from '../lib/api';
import { Card, CardHeader, Icon, StatusChip } from './ui';
import { CommissionedWarranty, type BookingWarranty } from './warranty';

function WarrantyList({ title, items, icon }: { title: string; items: string[]; icon: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="bg-surface-container-lowest rounded-lg">
      <button type="button" className="w-full flex items-center justify-between gap-2 p-space-sm text-left" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="flex items-center gap-2 font-label-ui text-label-ui text-on-surface">
          <Icon name={icon} className="text-base text-secondary" />
          {title} ({items.length})
        </span>
        <Icon name={open ? 'expand_less' : 'expand_more'} className="text-outline" />
      </button>
      {open && (
        <ol className="list-decimal pl-9 pr-space-sm pb-space-sm font-body-sm text-body-sm text-on-surface-variant flex flex-col gap-1">
          {items.length ? items.map((x, i) => <li key={i}>{x}</li>) : <li className="list-none -ml-5 text-outline">None listed</li>}
        </ol>
      )}
    </div>
  );
}

/** Charger (SKU) details as shown on Booking Detail; also the preview in Settings → Charger SKUs. */
export function ChargerCard({ sku, title = 'Charger', warranty, trackerLink, bookingLink }: { sku: BookingSku; title?: string; warranty?: BookingWarranty | null; trackerLink?: string; bookingLink?: (publicId: string) => string }) {
  const meta = (label: string, value: string) => (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="font-label-caps text-label-caps text-on-surface-variant">{label}</span>
      <span className="font-body-sm text-body-sm text-on-surface break-words">{value || '—'}</span>
    </div>
  );
  return (
    <Card>
      <CardHeader title={title} subtitle={`${sku.modelCode || 'SKU CODE'} • ${sku.modelName || 'Model name'}`.toUpperCase()} accent="cyan" badge={!sku.active ? <StatusChip tone="muted">Inactive SKU</StatusChip> : undefined} />
      <div className="p-space-lg flex flex-col gap-space-md">
        {warranty && <CommissionedWarranty w={warranty} trackerLink={trackerLink} bookingLink={bookingLink} />}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-space-md">
          {meta('SKU CODE', sku.modelCode)}
          {meta('CHARGER TYPE', sku.chargerType)}
          {meta('CONNECTORS', connectorsLabel(sku.connectors.filter((c) => c.standard || c.type)))}
          {meta('WARRANTY', sku.warrantyPeriodInDays > 0 ? warrantyLabel(sku.warrantyPeriodInDays) : '')}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-space-sm">
          <WarrantyList title="Inclusions" icon="check_circle" items={sku.warrantyDetails.inclusions} />
          <WarrantyList title="Exclusions" icon="block" items={sku.warrantyDetails.exclusions} />
        </div>
      </div>
    </Card>
  );
}
