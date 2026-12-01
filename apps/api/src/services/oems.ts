import type { Oem, Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { TEMPLATE_KEYS } from './email.js';
import { invoiceBrand, otherOemPatterns, renderInvoiceNumber, validateOemPattern } from './invoiceNumber.js';

type Db = Prisma.TransactionClient | typeof prisma;

export const INVOICE_CLIENT_CODE_RE = /^[A-Z]{2,4}$/;

export type ChecklistItem = { key: 'invoice_code' | 'pricing' | 'invoice_pattern' | 'email_templates' | 'dealer' | 'sku'; label: string; ok: boolean; detail: string };

/** Unlock checklist (Settings → OEMs → [OEM]). Unlock is allowed only when every item is ok. */
export async function oemChecklist(oemId: string, db: Db = prisma): Promise<{ ok: boolean; items: ChecklistItem[] }> {
  const oem = await db.oem.findUniqueOrThrow({ where: { id: oemId }, include: { pricing: true, invoiceSettings: true } });
  const [clash, dealers, skus, templates, brand, others] = await Promise.all([
    db.oem.count({ where: { invoiceClientCode: oem.invoiceClientCode, id: { not: oemId } } }),
    db.dealer.count({ where: { oemId, active: true } }),
    db.oemChargerSku.count({ where: { oemId, active: true, chargerSku: { active: true } } }),
    db.oemEmailTemplate.count({ where: { oemId, templateKey: { in: TEMPLATE_KEYS } } }),
    invoiceBrand(db as Prisma.TransactionClient),
    otherOemPatterns(db as Prisma.TransactionClient, oemId),
  ]);
  const pattern = oem.invoiceSettings?.pattern;
  const patternCheck = pattern ? validateOemPattern(pattern, brand, oem.invoiceClientCode, others) : null;
  const p = oem.pricing;
  const items: ChecklistItem[] = [
    {
      key: 'invoice_code',
      label: 'Invoice client code set and unique',
      ok: INVOICE_CLIENT_CODE_RE.test(oem.invoiceClientCode) && clash === 0,
      detail: `{CLIENT} = ${oem.invoiceClientCode}`,
    },
    {
      key: 'pricing',
      label: 'Survey and Installation Kit amounts set',
      ok: !!p && p.surveyAmountPaise != null && p.kitAmountPaise != null,
      detail: p && p.surveyAmountPaise != null && p.kitAmountPaise != null ? 'Set in Pricing' : 'Set both amounts in Pricing',
    },
    {
      key: 'invoice_pattern',
      label: 'Invoice numbering set, valid and unique',
      ok: !!patternCheck?.ok,
      detail: !pattern ? 'Set the pattern in Invoice numbering' : patternCheck!.ok ? `First number: ${renderInvoiceNumber(pattern, { brand, client: oem.invoiceClientCode, fy: '{FY}', seq: 1 })}` : patternCheck!.errors.join('; '),
    },
    {
      key: 'email_templates',
      label: 'Email templates set',
      ok: templates === TEMPLATE_KEYS.length,
      detail: `${templates} of ${TEMPLATE_KEYS.length} templates`,
    },
    { key: 'dealer', label: 'At least 1 active dealer assigned', ok: dealers > 0, detail: `${dealers} active dealer(s)` },
    { key: 'sku', label: 'At least 1 active charger SKU assigned', ok: skus > 0, detail: `${skus} active SKU(s)` },
  ];
  return { ok: items.every((i) => i.ok), items };
}

/** New bookings only for ACTIVE OEMs. */
export async function assertOemTakesBookings(oemId: string, db: Db = prisma) {
  const oem = await db.oem.findUnique({ where: { id: oemId }, select: { status: true, name: true } });
  if (!oem) throw new HttpError(422, 'INVALID_OEM', 'OEM not found');
  if (oem.status !== 'ACTIVE') throw new HttpError(422, 'OEM_NOT_ACTIVE', `${oem.name} is ${oem.status.toLowerCase()}: no new bookings`);
}

/** New payment requests: not for a SUSPENDED (or DRAFT) OEM. Open links, payments and refunds still complete. */
export async function assertOemTakesRequests(oemId: string, db: Db = prisma) {
  const oem = await db.oem.findUniqueOrThrow({ where: { id: oemId }, select: { status: true, name: true } });
  if (oem.status !== 'ACTIVE') throw new HttpError(422, 'OEM_NOT_ACTIVE', `${oem.name} is ${oem.status.toLowerCase()}: no new payment requests`);
}

/** Open (CREATED/SENT) payment requests of an OEM, shown in the Suspend confirm dialog. */
export const openRequestCount = (oemId: string, db: Db = prisma) =>
  db.paymentRequest.count({ where: { status: { in: ['CREATED', 'SENT'] }, bookingStage: { booking: { oemId } } } });

export const oemView = (o: Oem) => ({
  id: o.id,
  publicId: o.publicId,
  name: o.name,
  code: o.code,
  invoiceClientCode: o.invoiceClientCode,
  status: o.status,
  hasLogo: !!o.logoPath,
  supportContact: o.supportContact,
  emailSenderName: o.emailSenderName,
  emailShowLogo: o.emailShowLogo,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
});
