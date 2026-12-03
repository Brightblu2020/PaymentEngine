import type { Prisma } from '@prisma/client';
import { Router, type Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { getOemScope, scopeWhere } from '../services/oemScope.js';
import { assertAccessTo } from '../services/bookingRef.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { invoiceLabel, retryInvoice } from '../services/invoices.js';
import { readStored } from '../services/storage.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const PAGE_SIZE = 20;
const DateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Filters = z
  .object({
    q: z.string().trim().max(100).optional(),
    status: z.enum(['PENDING', 'CREATED', 'FAILED']).optional(),
    dealerId: z.string().uuid().optional(),
    tax: z.enum(['INTRA', 'INTER']).optional(),
    from: DateParam.optional(),
    to: DateParam.optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();
const IdParams = z.object({ id: z.string().uuid() });
const istDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - IST_OFFSET_MS);

function whereFrom(f: z.infer<typeof Filters>, oemIds: string[] | null): Prisma.ZohoDocumentWhereInput {
  const and: Prisma.ZohoDocumentWhereInput[] = [{ type: 'INVOICE' }, scopeWhere.invoice(oemIds)];
  if (f.q) {
    const c = { contains: f.q, mode: 'insensitive' as const };
    // Rows moved from the retired series keep their old number in raw_response.
    and.push({ OR: [{ zohoNumber: c }, { referenceNumber: c }, { rawResponse: { path: ['legacyInvoiceNumber'], string_contains: f.q } }, { bookingStage: { booking: { OR: [{ oemBookingId: c }, { publicId: c }] } } }, { dealer: { name: c } }] });
  }
  if (f.status) and.push({ status: f.status });
  if (f.dealerId) and.push({ dealerId: f.dealerId });
  if (f.tax === 'INTER') and.push({ igstPaise: { gt: 0 } });
  if (f.tax === 'INTRA') and.push({ igstPaise: 0 });
  if (f.from) and.push({ createdAt: { gte: istDay(f.from) } });
  if (f.to) and.push({ createdAt: { lt: new Date(istDay(f.to).getTime() + 86_400_000) } });
  return { AND: and };
}

const include = { oem: { select: { id: true, name: true, code: true } }, dealer: { select: { name: true, state: true, gstin: true } }, bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true } } } } } as const;
type Row = Prisma.ZohoDocumentGetPayload<{ include: typeof include }>;
const view = (i: Row) => ({
  id: i.id,
  invoiceNumber: invoiceLabel(i),
  zohoNumber: i.zohoNumber,
  referenceNumber: i.referenceNumber,
  documentDate: i.documentDate,
  bookingId: i.bookingStage?.booking.oemBookingId ?? '',
  publicId: i.bookingStage?.booking.publicId ?? '',
  oem: i.oem,
  stage: i.bookingStage?.stage ?? null,
  dealer: i.dealer,
  taxablePaise: toPaise(i.taxablePaise),
  cgstPaise: toPaise(i.cgstPaise),
  sgstPaise: toPaise(i.sgstPaise),
  igstPaise: toPaise(i.igstPaise),
  totalPaise: toPaise(i.amountPaise),
  status: i.status,
  hasPdf: !!i.pdfPath,
  lastError: i.lastError,
  createdAt: i.createdAt,
});

export const invoiceRouter = Router();

/** All roles, including Accountant, can list and download. */
invoiceRouter.get('/', requirePermission('invoices.view'), validate({ query: Filters }), async (req, res) => {
  const f = Filters.parse(req.query);
  const scope = await getOemScope(req);
  const where = whereFrom(f, scope.ids);
  const [total, rows, sums] = await Promise.all([
    prisma.zohoDocument.count({ where }),
    prisma.zohoDocument.findMany({ where, include, orderBy: { createdAt: 'desc' }, skip: (f.page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    prisma.zohoDocument.aggregate({ where, _sum: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true }, _count: true }),
  ]);
  const failed = await prisma.zohoDocument.count({ where: { type: 'INVOICE', status: 'FAILED', ...scopeWhere.invoice(scope.ids) } });
  res.json({
    page: f.page,
    pageSize: PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    summary: {
      count: sums._count,
      totalPaise: toPaise(sums._sum.amountPaise),
      taxPaise: toPaise(sums._sum.cgstPaise) + toPaise(sums._sum.sgstPaise) + toPaise(sums._sum.igstPaise),
      failed,
    },
    items: rows.map(view),
  });
});

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rupees = (p: number) => (p / 100).toFixed(2);

async function allRows(f: z.infer<typeof Filters>, oemIds: string[] | null) {
  return (await prisma.zohoDocument.findMany({ where: whereFrom(f, oemIds), include, orderBy: { createdAt: 'desc' }, take: 10_000 })).map(view);
}

invoiceRouter.get('/export.csv', requirePermission('reports.export'), validate({ query: Filters }), async (req, res) => {
  const rows = await allRows(Filters.parse(req.query), (await getOemScope(req)).ids);
  const head = ['Invoice number', 'Date', 'Booking ID', 'OEM', 'Stage', 'Dealer', 'Dealer state', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Zoho status'];
  const lines = rows.map((r) =>
    [r.invoiceNumber, (r.documentDate ?? r.createdAt).toISOString().slice(0, 10), r.bookingId, r.oem.name, r.stage, r.dealer.name, r.dealer.state, r.dealer.gstin, rupees(r.taxablePaise), rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise), rupees(r.totalPaise), r.status]
      .map(csvCell)
      .join(','),
  );
  res.type('text/csv').attachment('invoices.csv').send([head.join(','), ...lines].join('\n'));
});

invoiceRouter.get('/export.pdf', requirePermission('reports.export'), validate({ query: Filters }), async (req, res) => {
  const rows = await allRows(Filters.parse(req.query), (await getOemScope(req)).ids);
  res.type('application/pdf').attachment('invoices.pdf');
  streamListPdf(res, rows);
});

function streamListPdf(res: Response, rows: ReturnType<typeof view>[]) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 });
  doc.pipe(res);
  doc.fontSize(14).text('BrightBlu Payment Engine - Invoices').fontSize(9).text(`Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC • ${rows.length} invoices`).moveDown();
  const cols = [110, 60, 110, 150, 70, 60, 60, 60, 80, 60];
  const head = ['Invoice', 'Date', 'Booking', 'Dealer', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Zoho status'];
  const line = (cells: string[], bold = false) => {
    const y = doc.y;
    let x = 36;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    cells.forEach((c, i) => {
      doc.text(c, x, y, { width: cols[i]! - 4, lineBreak: false, ellipsis: true });
      x += cols[i]!;
    });
    doc.moveDown(0.6);
    if (doc.y > 540) doc.addPage();
  };
  line(head, true);
  for (const r of rows) {
    line([r.invoiceNumber, (r.documentDate ?? r.createdAt).toISOString().slice(0, 10), r.bookingId, r.dealer.name, rupees(r.taxablePaise), rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise), rupees(r.totalPaise), r.status]);
  }
  doc.end();
}

invoiceRouter.get('/:id/pdf', requirePermission('invoices.download'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'invoice', String(req.params.id));
  const inv = await prisma.zohoDocument.findUnique({ where: { id: String(req.params.id) } });
  if (!inv || inv.type !== 'INVOICE') throw new HttpError(404, 'NOT_FOUND', 'Invoice not found');
  if (!inv.pdfPath) throw new HttpError(409, 'PDF_NOT_READY', 'The PDF is not ready yet');
  res.type('application/pdf').attachment(`${invoiceLabel(inv).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(inv.pdfPath));
});

invoiceRouter.post('/:id/retry', requirePermission('invoices.retry'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'invoice', String(req.params.id));
  const id = String(req.params.id);
  await retryInvoice(id);
  await prisma.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'INVOICE_RETRY', entityType: 'zoho_document', entityId: id, ip: req.ip } });
  res.json({ ok: true });
});
