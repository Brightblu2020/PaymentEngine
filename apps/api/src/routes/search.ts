import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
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
  const accountantOnly = req.user!.role === 'ACCOUNTANT';
  const { ids } = await getOemScope(req);

  const bookingWhere: Prisma.BookingWhereInput = {
    ...scopeWhere.booking(ids),
    OR: [
      { oemBookingId: c },
      { publicId: c },
      { customerName: c },
      ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      { dealer: { name: c } },
      { oemDealer: { oemDealerCode: c } },
      { chargerSku: { OR: [{ skuCode: c }, { modelName: c }] } },
      { stages: { some: { paymentRequests: { some: { OR: [{ razorpayLinkId: c }, { referenceId: c }] } } } } },
      { stages: { some: { payments: { some: { razorpayPaymentId: c } } } } },
    ],
  };
  const invoiceWhere: Prisma.InvoiceWhereInput = {
    ...scopeWhere.invoice(ids),
    OR: [{ invoiceNumber: c }, { bookingStage: { booking: { OR: [{ oemBookingId: c }, { publicId: c }] } } }, { payment: { razorpayPaymentId: c } }, { dealer: { OR: [{ name: c }, { oemLinks: { some: { oemDealerCode: c } } }] } }],
  };
  const dealerWhere: Prisma.DealerWhereInput = {
    ...(ids ? { oemLinks: { some: { oemId: { in: ids } } } } : {}),
    OR: [{ name: c }, { gstin: c }, { oemLinks: { some: { oemDealerCode: c, ...(ids ? { oemId: { in: ids } } : {}) } } }],
  };

  const [bookings, bookingCount, invoices, invoiceCount, dealers, dealerCount] = await Promise.all([
    accountantOnly ? [] : prisma.booking.findMany({ where: bookingWhere, take: limit, orderBy: { updatedAt: 'desc' }, include: { dealer: { select: { name: true } }, chargerSku: { select: { skuCode: true } } } }),
    accountantOnly ? 0 : prisma.booking.count({ where: bookingWhere }),
    prisma.invoice.findMany({ where: invoiceWhere, take: limit, orderBy: { createdAt: 'desc' }, include: { dealer: { select: { name: true } }, bookingStage: { select: { stage: true, booking: { select: { oemBookingId: true, publicId: true } } } } } }),
    prisma.invoice.count({ where: invoiceWhere }),
    accountantOnly ? [] : prisma.dealer.findMany({ where: dealerWhere, take: limit, orderBy: { name: 'asc' }, include: { oemLinks: { select: { oemDealerCode: true } } } }),
    accountantOnly ? 0 : prisma.dealer.count({ where: dealerWhere }),
  ]);

  res.json({
    q,
    groups: [
      ...(accountantOnly
        ? []
        : [
            {
              key: 'bookings',
              label: 'Bookings',
              total: bookingCount,
              items: bookings.map((b) => ({ id: b.publicId, title: b.oemBookingId, subtitle: [b.customerName, b.phone, b.dealer.name, b.chargerSku.skuCode].filter(Boolean).join(' • '), href: `/bookings/${encodeURIComponent(b.publicId)}` })),
            },
          ]),
      {
        key: 'invoices',
        label: 'Invoices',
        total: invoiceCount,
        items: invoices.map((i) => ({
          id: i.id,
          title: i.invoiceNumber,
          subtitle: `${i.bookingStage.booking.oemBookingId} • ${i.dealer.name} • ₹${(toPaise(i.totalPaise) / 100).toLocaleString('en-IN')}`,
          href: `/invoices?q=${encodeURIComponent(i.invoiceNumber)}`,
        })),
      },
      ...(accountantOnly
        ? []
        : [
            {
              key: 'dealers',
              label: 'Dealers',
              total: dealerCount,
              items: dealers.map((d) => ({ id: d.id, title: d.name, subtitle: `${d.oemLinks.map((l) => l.oemDealerCode).join(', ')}${d.city ? ` • ${d.city}` : ''}${d.active ? '' : ' • inactive'}`, href: `/bookings?dealerId=${d.id}` })),
            },
          ]),
    ],
  });
});
