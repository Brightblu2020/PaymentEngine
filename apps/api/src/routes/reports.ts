import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { validate } from '../lib/validate.js';
import { getOemScope } from '../services/oemScope.js';
import { invoiceSkuText } from '../services/charger-sku.mapper.js';
import { HttpError } from '../lib/errors.js';
import { canSeePii } from '../services/pii.js';
import { previewReport, REPORT_TYPES, ReportFilters, streamCsv, streamPdf } from '../services/reports.js';

/** The warranty register also needs the warranty permission (view, or export to download). */
function assertWarranty(req: Parameters<typeof canSeePii>[0], type: string, key: 'warranty.view' | 'warranty.export') {
  if (type === 'warranty' && !req.permissions?.has(key)) throw new HttpError(403, 'FORBIDDEN', 'You do not have access to this', { required: [key] });
}

const TypeParams = z.object({ type: z.enum(REPORT_TYPES) });
const ExportParams = z.object({ type: z.enum(REPORT_TYPES), format: z.enum(['csv', 'pdf']) });

/** All roles, including Accountant. */
export const reportRouter = Router();

reportRouter.get('/:type', requirePermission('reports.view'), validate({ params: TypeParams, query: ReportFilters }), async (req, res) => {
  const { type } = TypeParams.parse(req.params);
  assertWarranty(req, type, 'warranty.view');
  res.json(await previewReport(type, { ...ReportFilters.parse(req.query), oemIds: (await getOemScope(req)).ids, pii: canSeePii(req) }));
});

/** Dealer list for the report filter (Accountant cannot call /dealers). */
reportRouter.get('/meta/dealers', requirePermission('reports.view'), validate({ query: z.object({}).strict() }), async (req, res) => {
  const { ids } = await getOemScope(req);
  res.json({ items: await prisma.dealer.findMany({ where: ids ? { oemId: { in: ids } } : {}, orderBy: { name: 'asc' }, select: { id: true, name: true } }) });
});

reportRouter.get('/:type/export.:format', requirePermission('reports.export'), validate({ params: ExportParams, query: ReportFilters }), async (req, res) => {
  const { type, format } = ExportParams.parse(req.params);
  assertWarranty(req, type, 'warranty.export');
  const scope = await getOemScope(req);
  const f = { ...ReportFilters.parse(req.query), oemIds: scope.ids, pii: canSeePii(req) };
  const user = req.user!;
  const oemName = scope.selected ? (await prisma.oem.findUnique({ where: { id: scope.selected }, select: { name: true } }))?.name : scope.allowed ? 'Allowed OEMs' : null;
  const dealerName = f.dealerId ? (await prisma.dealer.findUnique({ where: { id: f.dealerId }, select: { name: true } }))?.name : null;
  const sku = f.skuId ? await prisma.chargerSku.findUnique({ where: { id: f.skuId }, select: { skuCode: true, modelName: true } }) : null;
  const result = format === 'csv' ? await streamCsv(type, f, res) : await streamPdf(type, f, res, `${user.name} (${user.role})`, dealerName, sku ? invoiceSkuText(sku) : null, oemName);
  await prisma.auditLog.create({
    data: { actorId: user.id, actorRole: user.role, action: 'REPORT_EXPORTED', entityType: 'report', entityId: type, after: { format, filters: f, rows: result.rows, totals: result.totals }, ip: req.ip },
  });
});
