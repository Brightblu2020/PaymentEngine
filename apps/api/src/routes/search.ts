import { invoiceLabel } from '../services/invoices.js';
import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { can } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { canSeePii } from '../services/pii.js';
import { getOemScope, scopeWhere } from '../services/oemScope.js';
import { toPaise } from '../lib/money.js';
import { validate } from '../lib/validate.js';

const Query = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(100), limit: z.coerce.number().int().min(1).max(50).default(5) }).strict();

/**
 * Global search. Booking ID, invoice number, Razorpay payment/link ID, customer phone and name, charger SKU,
 * dealer name/code. Grouped results; Accountant sees Invoices only. "contains" matches use the
 * pg_trgm GIN indexes added in the 20261127180000 migration.
 */
export const searchRouter = Router();

searchRouter.get('/', validate({ query: Query }), async (req, res) => {
  const { q, limit } = Query.parse(req.query);
  const c = { contains: q, mode: 'insensitive' as const };
  const digits = q.replace(/\D/g, '');
  // Sections follow permissions (Step 5i): bookings and dealers need bookings.view, invoices invoices.view.
  const noBookings = !can(req, 'bookings.view');
  const noInvoices = !can(req, 'invoices.view');
  const pii = canSeePii(req);
  const { ids } = await getOemScope(req);

  const bookingWhere: Prisma.BookingWhereInput = {
    ...scopeWhere.booking(ids),
    OR: [
      { oemBookingId: c },
      { caseId: c },
      { publicId: c },
      { customerName: c },
      ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      { dealer: { name: c } },
      { dealer: { dealerCode: c } },
      { chargerSku: { OR: [{ skuCode: c }, { modelName: c }] } },
      // Step 7b: the commissioned charger ID and serial number.
      { warranty: { is: { OR: [{ chargerId: c }, { serialNumber: c }] } } },
      { stages: { some: { paymentRequests: { some: { OR: [{ razorpayLinkId: c }, { referenceId: c }] } } } } },
      { stages: { some: { payments: { some: { razorpayPaymentId: c } } } } },
    ],
  };
  const invoiceWhere: Prisma.ZohoDocumentWhereInput = {
    type: 'INVOICE',
    ...scopeWhere.invoice(ids),
    OR: [{ zohoNumber: c }, { referenceNumber: c }, { rawResponse: { path: ['legacyInvoiceNumber'], string_contains: q } }, { bookingStage: { booking: { OR: [{ oemBookingId: c }, { publicId: c }] } } }, { payment: { razorpayPaymentId: c } }, { dealer: { OR: [{ name: c }, { dealerCode: c }] } }],
  };
  const dealerWhere: Prisma.DealerWhereInput = {
    ...(ids ? { oemId: { in: ids } } : {}),
    OR: [{ name: c }, { gstin: c }, { dealerCode: c }],
  };

  const [bookings, bookingCount, invoices, invoiceCount, dealers, dealerCount] = await Promise.all([
    noBookings ? [] : prisma.booking.findMany({ where: bookingWhere, take: limit, orderBy: { updatedAt: 'desc' }, include: { dealer: { select: { name: true } }, chargerSku: { select: { skuCode: true } } } }),
    noBookings ? 0 : prisma.booking.count({ where: bookingWhere }),
    noInvoices ? [] : prisma.zohoDocument.findMany({ where: invoiceWhere, take: limit, orderBy: { createdAt: 'desc' }, include: { dealer: { select: { name: true } }, bookingStage: { select: { stage: true, booking: { select: { oemBookingId: true, publicId: true } } } } } }),
    noInvoices ? 0 : prisma.zohoDocument.count({ where: invoiceWhere }),
    noBookings ? [] : prisma.dealer.findMany({ where: dealerWhere, take: limit, orderBy: { name: 'asc' }, include: { oem: { select: { name: true } } } }),
    noBookings ? 0 : prisma.dealer.count({ where: dealerWhere }),
  ]);

  res.json({
    q,
    groups: [
      ...(noBookings
        ? []
        : [
            {
              key: 'bookings',
              label: 'Bookings',
              total: bookingCount,
              items: bookings.map((b) => ({ id: b.publicId, title: b.oemBookingId, subtitle: [b.caseId ? `Case ${b.caseId}` : null, b.customerName, pii ? b.phone : null, b.dealer.name, b.chargerSku.skuCode].filter(Boolean).join(' • '), href: `/bookings/${encodeURIComponent(b.publicId)}` })),
            },
          ]),
      ...(noInvoices ? [] : [{
        key: 'invoices',
        label: 'Invoices',
        total: invoiceCount,
        items: invoices.map((i) => ({
          id: i.id,
          title: invoiceLabel(i),
          subtitle: `${i.bookingStage?.booking.oemBookingId ?? ''} • ${i.dealer.name} • ₹${(toPaise(i.amountPaise) / 100).toLocaleString('en-IN')}`,
          href: `/invoices?q=${encodeURIComponent(i.zohoNumber ?? i.referenceNumber ?? '')}`,
        })),
      }]),
      ...(noBookings
        ? []
        : [
            {
              key: 'dealers',
              label: 'Dealers',
              total: dealerCount,
              items: dealers.map((d) => ({ id: d.id, title: d.name, subtitle: `${d.oem.name} • ${d.dealerCode}${d.city ? ` • ${d.city}` : ''}${d.active ? '' : ' • inactive'}`, href: `/bookings?dealerId=${d.id}` })),
            },
          ]),
    ],
  });
});
