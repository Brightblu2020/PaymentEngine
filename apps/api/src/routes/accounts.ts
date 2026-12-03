import type { Prisma, ZohoDocumentType } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { assertAccessTo } from '../services/bookingRef.js';
import { getOemScope, scopeWhere } from '../services/oemScope.js';
import { paymentSettlement } from '../services/settlements.js';
import { readStored } from '../services/storage.js';

/**
 * Accounts view (Step 6f): every Zoho document by day (IST), with totals and exports, and the full document chain
 * of a payment. Follows the user's OEM scope and the OEM switcher like every other list.
 */
export const accountsRouter = Router();

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const TABS = { INVOICES: 'INVOICE', QUOTES: 'QUOTE', CREDIT_NOTES: 'CREDIT_NOTE', SALES_RETURNS: 'SALES_RETURN' } as const;
const Query = z
  .object({
    range: z.enum(['TODAY', 'YESTERDAY', 'DAY_BEFORE', 'CUSTOM']).default('TODAY'),
    from: z.string().regex(YMD).optional(),
    to: z.string().regex(YMD).optional(),
    tab: z.enum(['INVOICES', 'QUOTES', 'CREDIT_NOTES', 'SALES_RETURNS']).default('INVOICES'),
    oemId: z.string().uuid().optional(),
    dealerId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict()
  .refine((q) => q.range !== 'CUSTOM' || (q.from && q.to && q.from <= q.to), { message: 'A custom range needs from ≤ to (YYYY-MM-DD)', path: ['from'] });
type Q = z.infer<typeof Query>;
const PAGE = 50;

/** The IST calendar days of a quick filter, as inclusive YYYY-MM-DD bounds. */
export function istRange(q: Pick<Q, 'range' | 'from' | 'to'>, now = Date.now()) {
  const day = (offset: number) => new Date(now + IST_MS - offset * DAY_MS).toISOString().slice(0, 10);
  if (q.range === 'CUSTOM') return { from: q.from!, to: q.to! };
  const d = day(q.range === 'TODAY' ? 0 : q.range === 'YESTERDAY' ? 1 : 2);
  return { from: d, to: d };
}

/** Documents of one tab and range: the date is the Zoho document date (a tax invoice = the payment date, IST). */
async function whereFor(req: Request, q: Q): Promise<Prisma.ZohoDocumentWhereInput> {
  const { from, to } = istRange(q);
  const scope = await getOemScope(req);
  return {
    AND: [
      scopeWhere.invoice(scope.ids),
      { type: TABS[q.tab] as ZohoDocumentType, status: 'CREATED', zohoId: { not: null } },
      { documentDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
      ...(q.oemId ? [{ oemId: q.oemId }] : []),
      ...(q.dealerId ? [{ dealerId: q.dealerId }] : []),
    ],
  };
}

const include = {
  oem: { select: { name: true } },
  dealer: { select: { id: true, name: true, gstin: true, dealerCode: true } },
  booking: { select: { publicId: true, oemBookingId: true } },
  bookingStage: { select: { stage: true } },
  payment: { select: { id: true, razorpayPaymentId: true, expectedSettlementDate: true, settlementId: true, batch: { select: { publicId: true } }, settlement: { select: { settledAt: true, utr: true } } } },
  refund: { select: { id: true, razorpayRefundId: true, publicId: true } },
} as const;
type Row = Prisma.ZohoDocumentGetPayload<{ include: typeof include }>;

const view = (d: Row) => ({
  id: d.id,
  type: d.type,
  number: d.zohoNumber,
  date: d.documentDate?.toISOString().slice(0, 10) ?? null,
  oem: d.oem.name,
  bookingId: d.booking?.oemBookingId ?? null,
  publicId: d.booking?.publicId ?? null,
  dealer: d.dealer,
  stage: d.bookingStage?.stage ?? null,
  taxablePaise: toPaise(d.taxablePaise),
  cgstPaise: toPaise(d.cgstPaise),
  sgstPaise: toPaise(d.sgstPaise),
  igstPaise: toPaise(d.igstPaise),
  totalPaise: toPaise(d.amountPaise),
  paymentId: d.payment?.id ?? null,
  razorpayPaymentId: d.payment?.razorpayPaymentId ?? null,
  razorpayRefundId: d.refund?.razorpayRefundId ?? null,
  batch: d.payment?.batch?.publicId ?? null,
  settlement: d.payment ? paymentSettlement(d.payment) : null,
  hasPdf: !!d.pdfPath,
});

async function totals(where: Prisma.ZohoDocumentWhereInput) {
  const s = await prisma.zohoDocument.aggregate({ where, _count: true, _sum: { taxablePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, amountPaise: true } });
  return { count: s._count, taxablePaise: toPaise(s._sum.taxablePaise), cgstPaise: toPaise(s._sum.cgstPaise), sgstPaise: toPaise(s._sum.sgstPaise), igstPaise: toPaise(s._sum.igstPaise), totalPaise: toPaise(s._sum.amountPaise) };
}

accountsRouter.get('/documents', requirePermission('accounts.view'), validate({ query: Query }), async (req, res) => {
  const q = Query.parse(req.query);
  const where = await whereFor(req, q);
  const [sum, rows, flags] = await Promise.all([
    totals(where),
    prisma.zohoDocument.findMany({ where, include, orderBy: [{ documentDate: 'asc' }, { zohoNumber: 'asc' }], skip: (q.page - 1) * PAGE, take: PAGE }),
    // Open reconciliation flags, so the accounts team sees what needs work (resolved in Reconciliation).
    prisma.reconciliationItem.groupBy({ by: ['kind'], where: { status: 'OPEN' }, _count: true }),
  ]);
  res.json({
    range: istRange(q),
    tab: q.tab,
    page: q.page,
    pageSize: PAGE,
    totalPages: Math.max(1, Math.ceil(sum.count / PAGE)),
    totals: sum,
    openFlags: flags.map((f) => ({ kind: f.kind, count: f._count })).sort((a, b) => b.count - a.count),
    items: rows.map(view),
  });
});

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rupees = (p: number) => (p / 100).toFixed(2);
const HEAD = ['Number', 'Date', 'OEM', 'OEM booking ID', 'Dealer', 'Dealer GSTIN', 'Stage', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Razorpay payment', 'Razorpay refund', 'Batch', 'Settlement'];
const cells = (r: ReturnType<typeof view>) => [r.number, r.date, r.oem, r.bookingId, r.dealer.name, r.dealer.gstin, r.stage, rupees(r.taxablePaise), rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise), rupees(r.totalPaise), r.razorpayPaymentId, r.razorpayRefundId, r.batch, r.settlement ? `${r.settlement.status}${r.settlement.utr ? ` ${r.settlement.utr}` : ''}` : ''];

async function exportRows(req: Request, res: Response, format: 'csv' | 'pdf') {
  const q = Query.parse(req.query);
  const where = await whereFor(req, q);
  const [sum, rows] = await Promise.all([totals(where), prisma.zohoDocument.findMany({ where, include, orderBy: [{ documentDate: 'asc' }, { zohoNumber: 'asc' }], take: 20_000 })]);
  const list = rows.map(view);
  const { from, to } = istRange(q);
  const name = `accounts-${q.tab.toLowerCase()}-${from}${to !== from ? `-to-${to}` : ''}`;
  await prisma.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'ACCOUNTS_EXPORTED', entityType: 'accounts', entityId: q.tab, after: { format, from, to, oemId: q.oemId ?? null, dealerId: q.dealerId ?? null, rows: list.length, totalPaise: sum.totalPaise }, ip: req.ip } });
  if (format === 'csv') {
    const total = ['TOTAL', '', '', '', '', '', '', rupees(sum.taxablePaise), rupees(sum.cgstPaise), rupees(sum.sgstPaise), rupees(sum.igstPaise), rupees(sum.totalPaise), '', '', '', ''];
    // UTF-8 BOM so Excel shows ₹ and names correctly; totals row at the end.
    res.type('text/csv').attachment(`${name}.csv`).send('﻿' + [HEAD, ...list.map(cells), total].map((r) => r.map(csvCell).join(',')).join('\r\n'));
    return;
  }
  res.type('application/pdf').attachment(`${name}.pdf`);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  doc.pipe(res);
  doc.fontSize(13).text(`BrightBlu - ${q.tab.replace('_', ' ').toLowerCase()} ${from}${to !== from ? ` to ${to}` : ''}`).fontSize(8).text(`${sum.count} documents • total Rs. ${rupees(sum.totalPaise)} • taxable ${rupees(sum.taxablePaise)} • CGST ${rupees(sum.cgstPaise)} • SGST ${rupees(sum.sgstPaise)} • IGST ${rupees(sum.igstPaise)}`).moveDown();
  const cols = [70, 50, 55, 70, 110, 80, 45, 50, 40, 40, 40, 55, 80];
  const line = (c: string[], bold = false) => {
    const y = doc.y;
    let x = 30;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7);
    c.forEach((t, i) => {
      doc.text(t, x, y, { width: cols[i]! - 3, lineBreak: false, ellipsis: true });
      x += cols[i]!;
    });
    doc.moveDown(0.6);
    if (doc.y > 560) doc.addPage();
  };
  line(HEAD.slice(0, 13), true);
  for (const r of list) line(cells(r).slice(0, 13).map((v) => String(v ?? '')));
  doc.end();
}

accountsRouter.get('/documents/export.csv', requirePermission('accounts.export'), validate({ query: Query }), (req, res) => exportRows(req, res, 'csv'));
accountsRouter.get('/documents/export.pdf', requirePermission('accounts.export'), validate({ query: Query }), (req, res) => exportRows(req, res, 'pdf'));

const IdParams = z.object({ id: z.string().uuid() }).strict();

/** Any Zoho document's PDF (quote, tax invoice, credit note) for the accounts team; only through the API. */
accountsRouter.get('/documents/:id/pdf', requirePermission('accounts.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'invoice', String(req.params.id));
  const d = await prisma.zohoDocument.findUnique({ where: { id: String(req.params.id) } });
  if (!d) throw new HttpError(404, 'NOT_FOUND', 'Document not found');
  if (!d.pdfPath) throw new HttpError(409, 'PDF_NOT_READY', 'This document has no PDF');
  res.type('application/pdf').attachment(`${(d.zohoNumber ?? d.publicId).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(d.pdfPath));
});

type ChainDoc = { id: string; type: ZohoDocumentType; number: string | null; date: string | null; amountPaise: number; status: string; zohoStatus: string | null; hasPdf: boolean; error: string | null };
const chainDoc = (d: { id: string; type: ZohoDocumentType; zohoNumber: string | null; documentDate: Date | null; amountPaise: bigint; status: string; zohoStatus: string | null; pdfPath: string | null; lastError: string | null }): ChainDoc => ({
  id: d.id,
  type: d.type,
  number: d.zohoNumber,
  date: d.documentDate?.toISOString().slice(0, 10) ?? null,
  amountPaise: toPaise(d.amountPaise),
  status: d.status,
  zohoStatus: d.zohoStatus,
  hasPdf: !!d.pdfPath,
  error: d.status === 'CREATED' ? null : d.lastError,
});

/**
 * The document chain of one payment: per paid request (allocation) Quote → Tax invoice → Zoho payment entry →
 * for each refund (Sales return → Credit note → Refund entry), and the Razorpay settlement of the payment.
 */
accountsRouter.get('/payments/:id/chain', requirePermission('accounts.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const id = String(req.params.id);
  await assertAccessTo(req, 'payment', id);
  const p = await prisma.payment.findUnique({
    where: { id },
    include: {
      batch: { select: { publicId: true } },
      settlement: { select: { id: true, settledAt: true, utr: true, amountPaise: true } },
      allocations: {
        orderBy: { createdAt: 'asc' },
        include: {
          bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true, dealer: { select: { name: true } }, oem: { select: { name: true } } } } } },
          paymentRequest: { select: { publicId: true, zohoDocuments: { where: { type: 'QUOTE' }, orderBy: { createdAt: 'desc' }, take: 1 } } },
          zohoDocuments: { orderBy: { createdAt: 'asc' } },
          refunds: { orderBy: { createdAt: 'asc' }, select: { id: true, publicId: true, status: true, amountPaise: true, razorpayRefundId: true } },
        },
      },
    },
  });
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Payment not found');
  res.json({
    payment: { id: p.id, razorpayPaymentId: p.razorpayPaymentId, amountPaise: toPaise(p.amountPaise), status: p.status, capturedAt: p.capturedAt, batch: p.batch?.publicId ?? null },
    settlement: { ...paymentSettlement(p), netPaise: p.settlement ? toPaise(p.settlement.amountPaise) : null },
    allocations: p.allocations.map((a) => {
      const docs = a.zohoDocuments;
      const ofType = (t: ZohoDocumentType, refundId?: string) => docs.filter((d) => d.type === t && (refundId === undefined || d.refundId === refundId)).map(chainDoc);
      const quote = a.paymentRequest?.zohoDocuments[0];
      return {
        id: a.id,
        amountPaise: toPaise(a.amountPaise),
        requestId: a.paymentRequest?.publicId ?? null,
        booking: { publicId: a.bookingStage.booking.publicId, oemBookingId: a.bookingStage.booking.oemBookingId, dealer: a.bookingStage.booking.dealer.name, oem: a.bookingStage.booking.oem.name, stage: a.bookingStage.stage },
        quote: quote ? chainDoc(quote) : null,
        invoice: ofType('INVOICE')[0] ?? null,
        paymentEntry: ofType('CUSTOMER_PAYMENT')[0] ?? null,
        refunds: a.refunds.map((r) => ({
          id: r.id,
          publicId: r.publicId,
          status: r.status,
          amountPaise: toPaise(r.amountPaise),
          razorpayRefundId: r.razorpayRefundId,
          salesReturn: ofType('SALES_RETURN', r.id)[0] ?? null,
          creditNote: ofType('CREDIT_NOTE', r.id)[0] ?? null,
          refundEntry: ofType('CREDIT_NOTE_REFUND', r.id)[0] ?? null,
        })),
      };
    }),
  });
});
