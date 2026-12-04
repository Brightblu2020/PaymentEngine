/**
 * Step 7b: Warranty Tracker API (/api/v1/warranties, staff and OEM users) and the dealer portal's warranty routes.
 * Every query runs inside the central OEM / dealer scope. Bookings and Tata Power columns are only read.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { resolveBookingFor } from '../services/bookingRef.js';
import { getOemScope } from '../services/oemScope.js';
import { canSeePii } from '../services/pii.js';
import { streamCsv, streamPdf } from '../services/reports.js';
import { saveSettings } from '../services/settingsStore.js';
import { EXPIRING_SOON_KEY, getExpiringSoonDays, isValidDay } from '../services/warranty.js';
import { setManualWarranty, warrantyDetail } from '../services/warrantyDetail.js';
import { countWarranties, listWarrantyRows, warrantyContext, warrantyKpis, WarrantyFilters, WarrantyListQuery, type WarrantyFilterInput } from '../services/warrantyList.js';
import { syncAllWarranties } from '../services/warrantySync.js';

const RefParams = z.object({ ref: z.string().trim().min(1).max(60) }).strict();
const ExportParams = z.object({ format: z.enum(['csv', 'pdf']) }).strict();
const ManualBody = z
  .object({
    commissionedOn: z.string().refine(isValidDay, 'Use a real date as YYYY-MM-DD'),
    serialNumber: z.string().trim().max(60).regex(/^[A-Za-z0-9\-/_.]*$/, 'Letters, digits and - / _ . only').nullable().optional(),
    /** Same length limit as the commissioning app's charger ID. */
    chargerId: z.string().trim().max(100).regex(/^[A-Za-z0-9\-/_.:]*$/, 'Letters, digits and - / _ . : only').nullable().optional(),
  })
  .strict();
const SettingBody = z.object({ expiringSoonDays: z.number().int().min(1).max(365) }).strict();

/** List + KPI tiles (one call, the same filters). */
async function listResponse(req: Request, q: z.infer<typeof WarrantyListQuery>) {
  const { page, pageSize, ...f } = q;
  const ctx = await warrantyContext();
  const [total, items, kpis] = await Promise.all([countWarranties(f, ctx), listWarrantyRows(f, ctx, canSeePii(req), (page - 1) * pageSize, pageSize), warrantyKpis(f, ctx)]);
  return { items, total, page, pageSize, kpis, expiringSoonDays: ctx.soonDays, today: ctx.today.toISOString().slice(0, 10) };
}

/** CSV / PDF of the current filters, through the report exporter (type "warranty"), audited. */
async function exportWarranties(req: Request, res: Response, format: 'csv' | 'pdf', f: WarrantyFilterInput) {
  const user = req.user!;
  const scope = await getOemScope(req);
  const filters = { oemIds: scope.ids, warranty: f, pii: canSeePii(req) };
  const oemName = f.oemId ? (await prisma.oem.findUnique({ where: { id: f.oemId }, select: { name: true } }))?.name : scope.selected ? (await prisma.oem.findUnique({ where: { id: scope.selected }, select: { name: true } }))?.name : null;
  const dealerName = f.dealerId ? (await prisma.dealer.findUnique({ where: { id: f.dealerId }, select: { name: true } }))?.name : null;
  const sku = f.skuId ? await prisma.chargerSku.findUnique({ where: { id: f.skuId }, select: { skuCode: true, modelName: true } }) : null;
  const result = format === 'csv' ? await streamCsv('warranty', filters, res) : await streamPdf('warranty', filters, res, `${user.name} (${user.role})`, dealerName, sku ? `${sku.skuCode} – ${sku.modelName}` : null, oemName);
  await prisma.auditLog.create({ data: { actorId: user.id, actorRole: user.role, action: 'WARRANTY_EXPORTED', entityType: 'report', entityId: 'warranty', after: { format, filters: f, rows: result.rows }, ip: req.ip ?? null } });
}

export const warrantyRouter = Router();

warrantyRouter.get('/', requirePermission('warranty.view'), validate({ query: WarrantyListQuery }), async (req, res) => {
  res.json(await listResponse(req, WarrantyListQuery.parse(req.query)));
});

warrantyRouter.get('/export.:format', requirePermission('warranty.export'), validate({ params: ExportParams, query: WarrantyFilters }), async (req, res) => {
  await exportWarranties(req, res, ExportParams.parse(req.params).format, WarrantyFilters.parse(req.query));
});

/** Filter options: dealers and SKUs within the user's scope. */
warrantyRouter.get('/meta/options', requirePermission('warranty.view'), validate({ query: none }), async (_req, res) => {
  const [dealers, skus] = await Promise.all([
    prisma.dealer.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, dealerCode: true, oemId: true } }),
    prisma.chargerSku.findMany({ where: { bookings: { some: {} } }, orderBy: { skuCode: 'asc' }, select: { id: true, skuCode: true, modelName: true } }),
  ]);
  res.json({ dealers: dealers.map((d) => ({ id: d.id, name: d.name, code: d.dealerCode, oemId: d.oemId })), skus: skus.map((s) => ({ id: s.id, code: s.skuCode, name: s.modelName })) });
});

/** "Sync now": the same sync as the 15-minute job. */
warrantyRouter.post('/sync', requirePermission('warranty.edit'), validate({ body: z.object({}).strict().optional(), query: none }), async (req, res) => {
  const result = await syncAllWarranties();
  const user = req.user!;
  await prisma.auditLog.create({ data: { actorId: user.id, actorRole: user.role, action: 'WARRANTY_SYNC_RUN', entityType: 'warranty', after: result, ip: req.ip ?? null } });
  res.json(result);
});

/** Expiring-soon threshold (Admin). */
warrantyRouter.get('/settings', requirePermission('warranty.view'), validate({ query: none }), async (_req, res) => {
  res.json({ expiringSoonDays: await getExpiringSoonDays() });
});
warrantyRouter.put('/settings', requirePermission('settings.system'), validate({ body: SettingBody, query: none }), async (req, res) => {
  const b = SettingBody.parse(req.body);
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { [EXPIRING_SOON_KEY]: b.expiringSoonDays }, req.user!, req.ip, 'warranty'));
  res.json({ changed, expiringSoonDays: b.expiringSoonDays });
});

warrantyRouter.get('/:ref', requirePermission('warranty.view'), validate({ params: RefParams, query: none }), async (req, res) => {
  const b = await resolveBookingFor(req, String(req.params.ref));
  res.json(await warrantyDetail(req, b.id));
});

warrantyRouter.put('/:ref/manual', requirePermission('warranty.edit'), validate({ params: RefParams, body: ManualBody, query: none }), async (req, res) => {
  const b = await resolveBookingFor(req, String(req.params.ref));
  await setManualWarranty(req, b.id, ManualBody.parse(req.body));
  res.json(await warrantyDetail(req, b.id));
});

/* ---------- Dealer portal (mounted under /api/v1/dealer): view only, own dealer (central scope) ---------- */

export const dealerWarrantyRouter = Router();

dealerWarrantyRouter.get('/warranties', requirePermission('warranty.view'), validate({ query: WarrantyListQuery }), async (req, res) => {
  const q = WarrantyListQuery.parse(req.query);
  // The dealer's own bookings only; OEM and dealer filters do not apply here.
  res.json(await listResponse(req, { ...q, oemId: undefined, dealerId: undefined }));
});

dealerWarrantyRouter.get('/warranties/:ref', requirePermission('warranty.view'), validate({ params: RefParams, query: none }), async (req, res) => {
  const ref = String(req.params.ref).toUpperCase();
  const b = await prisma.booking.findFirst({ where: { OR: [{ publicId: ref }, { oemBookingId: ref }] }, select: { id: true } });
  if (!b) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'No booking with this ID');
  res.json(await warrantyDetail(req, b.id, { dealerView: true }));
});
