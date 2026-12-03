import type { Prisma, StageType } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { financialYear, istDate } from '../lib/fy.js';
import { toPaise } from '../lib/money.js';
import { getAccountingRules } from './accountingRules.js';
import { formatInr } from './email.js';
import { sendBookingEmail } from './emailThread.js';
import { gstBreakdown } from './gst.js';
import { companyStateCode, dealerStateCode, splitGst } from './company.js';
import { enqueueJob } from './jobs.js';
import { STAGE_LABEL } from './paymentRequests.js';
import { quoteOfRequest, salesDocFor, zohoSetupFor } from './quotes.js';
import { readStored, saveFile } from './storage.js';
import { ZohoError, zoho, type ZohoDoc } from './zoho/index.js';

/** Zoho payment mode for Razorpay receipts (customer payments and credit note refunds). */
export const ZOHO_PAYMENT_MODE = 'Razorpay';

const RECEIPT_GRACE_MS = 30 * 60 * 1000;

/**
 * Jobs CREATE_TAX_INVOICE, RECORD_ZOHO_PAYMENT and SEND_RECEIPT take an allocation id (one paid request). Jobs queued before
 * Step 5i carry a payment id: that payment's (single) allocation is used.
 */
export async function resolveAllocationId(ref: string, db: Pick<typeof prisma, 'paymentAllocation'> = prisma) {
  const a = await db.paymentAllocation.findUnique({ where: { id: ref }, select: { id: true } });
  if (a) return a.id;
  const first = await db.paymentAllocation.findFirst({ where: { paymentId: ref }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  return first?.id ?? null;
}

/** Display number of a tax invoice: Zoho's number, else the old custom number of a migrated row, else pending. */
export function invoiceLabel(d: { zohoNumber: string | null; rawResponse?: unknown; publicId?: string }) {
  if (d.zohoNumber) return d.zohoNumber;
  const legacy = (d.rawResponse as { legacyInvoiceNumber?: string } | null)?.legacyInvoiceNumber;
  return legacy ?? 'Pending Zoho number';
}

/** Prisma include for an allocation's tax invoice: `zohoDocuments: INVOICE_OF_ALLOCATION` → `[0]`. */
export const INVOICE_OF_ALLOCATION = { where: { type: 'INVOICE' as const }, orderBy: { createdAt: 'asc' as const }, take: 1 };

/** The tax invoice row of one allocation (zoho_documents, type INVOICE), if any. */
export const invoiceOfAllocation = (allocationId: string, db: Pick<typeof prisma, 'zohoDocument'> = prisma) =>
  db.zohoDocument.findFirst({ where: { type: 'INVOICE', paymentAllocationId: allocationId }, orderBy: { createdAt: 'asc' } });

/**
 * The tax invoice row of an allocation, created PENDING (no number) on first use under a per-allocation lock,
 * with the GST split of the request's snapshot. Zoho fills in the number, date and amounts (createTaxInvoice).
 */
async function ensureInvoiceRow(allocationId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${allocationId}`}))`;
    const existing = await invoiceOfAllocation(allocationId, tx);
    if (existing) return existing;
    const a = await tx.paymentAllocation.findUniqueOrThrow({
      where: { id: allocationId },
      include: { payment: true, paymentRequest: true, bookingStage: { include: { booking: { include: { dealer: true } } } } },
    });
    if (a.payment.status === 'FAILED') return null;
    const booking = a.bookingStage.booking;
    const total = toPaise(a.amountPaise);
    const req = a.paymentRequest;
    const taxable = req?.taxablePaise != null && toPaise(req.amountPaise) === total ? toPaise(req.taxablePaise) : gstBreakdown(total, Number(req?.gstRate ?? a.bookingStage.gstRate), 'INCLUSIVE').taxablePaise;
    const split = splitGst(total - taxable, dealerStateCode(booking.dealer), await companyStateCode(tx));
    const inv = await tx.zohoDocument.create({
      data: {
        type: 'INVOICE',
        status: 'PENDING',
        documentDate: istDate(a.payment.capturedAt ?? a.payment.createdAt),
        amountPaise: BigInt(total),
        taxablePaise: BigInt(taxable),
        cgstPaise: BigInt(split.cgstPaise),
        sgstPaise: BigInt(split.sgstPaise),
        igstPaise: BigInt(split.igstPaise),
        oemId: booking.oemId,
        dealerId: booking.dealer.id,
        bookingId: booking.id,
        bookingStageId: a.bookingStageId,
        paymentRequestId: req?.id ?? null,
        paymentId: a.paymentId,
        paymentAllocationId: allocationId,
        referenceNumber: req?.publicId ?? a.publicId,
      },
    });
    await tx.auditLog.create({ data: { action: 'INVOICE_CREATED', entityType: 'zoho_document', entityId: inv.id, after: { type: 'INVOICE', paymentId: a.paymentId, allocationId, totalPaise: total, referenceNumber: inv.referenceNumber } } });
    return inv;
  });
}

/** Saves a step failure on the tax invoice row; a retryable one is thrown so the job runner backs off. */
async function stepFailed(invoiceId: string, step: string, e: unknown, finalStatus: 'PENDING' | 'FAILED') {
  const msg = `${step}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
  await prisma.zohoDocument.update({ where: { id: invoiceId }, data: { status: finalStatus, lastError: msg } });
  return msg;
}

/**
 * Job CREATE_TAX_INVOICE (ref = allocation id; the old CREATE_INVOICE name runs it too). Creates the Zoho tax
 * invoice from the request's quote: same item, tax, place of supply and rate; invoice date = payment date (IST);
 * reference = the request's public_id; Zoho numbers it. A request without a quote (sent before Step 6b) gets the
 * same invoice built from its own data, with no parent. Looked up by reference first, so a retry never
 * duplicates. Zoho's total must equal the allocation. Then the quote is marked accepted and the payment entry queued.
 */
export async function createTaxInvoice(ref: string) {
  const allocationId = await resolveAllocationId(ref);
  if (!allocationId) return;
  let inv = await ensureInvoiceRow(allocationId);
  if (!inv) return;
  if (inv.zohoId && inv.status === 'CREATED') {
    await enqueueJob(prisma, 'RECORD_ZOHO_PAYMENT', allocationId);
    return;
  }
  const a = await prisma.paymentAllocation.findUniqueOrThrow({
    where: { id: allocationId },
    include: {
      payment: true,
      paymentRequest: true,
      bookingStage: { include: { booking: { include: { dealer: true, oem: { select: { name: true } }, chargerSku: { select: { modelName: true, skuCode: true } } } } } },
    },
  });
  const stage = a.bookingStage.stage;
  const booking = a.bookingStage.booking;
  const req = a.paymentRequest;
  const amount = toPaise(a.amountPaise);
  const paidAt = a.payment.capturedAt ?? a.payment.createdAt;
  const reference = req?.publicId ?? a.publicId;

  const setup = await zohoSetupFor(prisma, { oemId: booking.oemId, stage, dealer: booking.dealer });
  if (!setup.ok) {
    // Not retryable until someone fixes the setup; Retry on the Invoices screen runs it again.
    await stepFailed(inv.id, 'Tax invoice', new Error(setup.message), 'FAILED');
    return;
  }
  const quote = req ? await quoteOfRequest(req.id) : null;
  let doc: ZohoDoc;
  try {
    doc = (inv.zohoId ? await zoho().getInvoice(inv.zohoId) : await zoho().findInvoiceByReference(reference)) ?? (await createInZoho());
  } catch (e) {
    const retry = e instanceof ZohoError ? e.retryable : true;
    await stepFailed(inv.id, 'Tax invoice', e, retry ? 'PENDING' : 'FAILED');
    if (retry) throw e;
    return;
  }
  async function createInZoho() {
    const taxable = req?.taxablePaise != null && toPaise(req.amountPaise) === amount ? toPaise(req.taxablePaise) : toPaise(inv!.taxablePaise);
    return zoho().createInvoiceFromEstimate({
      ...salesDocFor({ stage, booking, setup: setup as Extract<typeof setup, { ok: true }>, gstMode: req?.gstMode ?? 'INCLUSIVE', amountPaise: amount, taxablePaise: taxable, referenceNumber: reference, date: paidAt }),
      estimateId: quote?.zohoId ?? null,
    });
  }

  inv = await prisma.zohoDocument.update({ where: { id: inv.id }, data: { ...(await zohoFields(doc, booking.dealer)), parentDocumentId: quote?.id ?? null, lastError: null } });
  if (doc.totalPaise !== amount) {
    const msg = `Zoho invoice ${doc.number} total ${doc.totalPaise} paise differs from the payment ${amount} paise`;
    await prisma.$transaction([
      prisma.zohoDocument.update({ where: { id: inv.id }, data: { status: 'FAILED', lastError: msg } }),
      prisma.auditLog.create({ data: { action: 'INVOICE_AMOUNT_MISMATCH', entityType: 'zoho_document', entityId: inv.id, after: { invoiceNumber: doc.number, zohoTotalPaise: doc.totalPaise, allocationPaise: amount } } }),
    ]);
    console.error(`[invoice] ${msg} (allocation ${a.publicId})`);
    return;
  }
  await prisma.$transaction(async (tx) => {
    await tx.zohoDocument.update({ where: { id: inv!.id }, data: { status: 'CREATED' } });
    await tx.auditLog.create({ data: { action: 'INVOICE_CREATED_IN_ZOHO', entityType: 'zoho_document', entityId: inv!.id, after: { invoiceNumber: doc.number, zohoId: doc.id, quoteNumber: quote?.zohoNumber ?? null, fromQuote: !!quote?.zohoId, totalPaise: doc.totalPaise } } });
    await enqueueJob(tx, 'RECORD_ZOHO_PAYMENT', allocationId);
  });
  if (quote?.zohoId && quote.zohoStatus !== 'accepted' && quote.zohoStatus !== 'invoiced') {
    try {
      await zoho().markEstimate(quote.zohoId, 'accepted');
      await prisma.zohoDocument.update({ where: { id: quote.id }, data: { zohoStatus: 'accepted' } });
    } catch (e) {
      console.error(`[invoice] could not mark quote ${quote.zohoNumber} accepted: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** Zoho's number, status, date and amounts for a row; the tax total is split CGST/SGST or IGST by the dealer's state. */
async function zohoFields(doc: ZohoDoc, dealer: { gstin: string | null; state: string | null }) {
  const same = dealerStateCode(dealer) === (await companyStateCode());
  const tax = doc.taxTotalPaise;
  return {
    zohoId: doc.id,
    zohoNumber: doc.number || null,
    zohoStatus: doc.status || null,
    ...(doc.date ? { documentDate: new Date(`${doc.date}T00:00:00Z`) } : {}),
    amountPaise: BigInt(doc.totalPaise),
    taxablePaise: BigInt(doc.subTotalPaise),
    cgstPaise: same ? BigInt(Math.floor(tax / 2)) : 0n,
    sgstPaise: same ? BigInt(tax - Math.floor(tax / 2)) : 0n,
    igstPaise: same ? 0n : BigInt(tax),
    rawResponse: doc.raw as Prisma.InputJsonValue,
  };
}

/**
 * Job RECORD_ZOHO_PAYMENT (ref = allocation id): one Zoho customer payment per tax invoice, also inside a bulk
 * payment. Amount = the allocation, date = payment date, mode Razorpay, deposit account from the accounting
 * rules, reference = Razorpay payment ID, description = the batch's public id. Looked up first (reference +
 * invoice), so a retry never duplicates. Then the invoice PDF is saved.
 */
export async function recordZohoPayment(ref: string) {
  const allocationId = await resolveAllocationId(ref);
  if (!allocationId) return;
  const inv = await invoiceOfAllocation(allocationId);
  if (!inv?.zohoId || inv.status !== 'CREATED') return; // the invoice step queues this again when it is done
  const existing = await prisma.zohoDocument.findFirst({ where: { type: 'CUSTOMER_PAYMENT', paymentAllocationId: allocationId, zohoId: { not: null } } });
  if (!existing) {
    const a = await prisma.paymentAllocation.findUniqueOrThrow({ where: { id: allocationId }, include: { payment: { include: { batch: { select: { publicId: true } } } } } });
    const p = a.payment;
    const amount = toPaise(a.amountPaise);
    const paidAt = p.capturedAt ?? p.createdAt;
    let doc: ZohoDoc;
    try {
      doc =
        (await zoho().findCustomerPayment(p.razorpayPaymentId, inv.zohoId)) ??
        (await zoho().createCustomerPayment({
          customerId: (await prisma.dealer.findUniqueOrThrow({ where: { id: inv.dealerId }, select: { zohoContactId: true } })).zohoContactId ?? '',
          invoiceId: inv.zohoId,
          amountPaise: amount,
          date: paidAt,
          paymentMode: ZOHO_PAYMENT_MODE,
          accountId: (await getAccountingRules()).zohoDepositAccountId,
          referenceNumber: p.razorpayPaymentId,
          description: p.batch ? `Bulk payment ${p.batch.publicId}` : `Payment for ${inv.referenceNumber ?? a.publicId}`,
        }));
    } catch (e) {
      const retry = e instanceof ZohoError ? e.retryable : true;
      await prisma.zohoDocument.update({ where: { id: inv.id }, data: { lastError: `Payment entry: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000) } });
      if (retry) throw e;
      return;
    }
    await prisma.$transaction(async (tx) => {
      const row = await tx.zohoDocument.create({
        data: {
          type: 'CUSTOMER_PAYMENT',
          status: 'CREATED',
          zohoId: doc.id,
          zohoNumber: doc.number || null,
          zohoStatus: doc.status || null,
          documentDate: istDate(paidAt),
          amountPaise: BigInt(amount),
          oemId: inv.oemId,
          dealerId: inv.dealerId,
          bookingId: inv.bookingId,
          bookingStageId: inv.bookingStageId,
          paymentRequestId: inv.paymentRequestId,
          paymentId: inv.paymentId,
          paymentAllocationId: allocationId,
          parentDocumentId: inv.id,
          referenceNumber: p.razorpayPaymentId,
          rawResponse: doc.raw as Prisma.InputJsonValue,
        },
      });
      await tx.zohoDocument.update({ where: { id: inv.id }, data: { lastError: null } });
      await tx.auditLog.create({ data: { action: 'ZOHO_PAYMENT_RECORDED', entityType: 'zoho_document', entityId: row.id, after: { invoiceNumber: inv.zohoNumber, paymentNumber: row.zohoNumber, razorpayPaymentId: p.razorpayPaymentId, amountPaise: amount, batch: p.batch?.publicId ?? null } } });
    });
  }
  // Zoho moves the invoice from draft to paid once the payment is applied; keep its status in step.
  try {
    const fresh = await zoho().getInvoice(inv.zohoId);
    if (fresh.status && fresh.status !== inv.zohoStatus) await prisma.zohoDocument.update({ where: { id: inv.id }, data: { zohoStatus: fresh.status } });
  } catch (e) {
    console.error(`[invoice] could not read ${inv.zohoNumber} status from Zoho: ${e instanceof Error ? e.message : e}`);
  }
  await enqueueJob(prisma, 'SAVE_INVOICE_PDF', inv.id);
}

/** Invoice line text. The Installation Kit line names the charger (SKU); the Survey line does not. */
export const invoiceLineDescription = (stage: StageType, base: string, chargerSkuName: string | null | undefined) =>
  stage === 'INSTALLATION_KIT' && chargerSkuName ? `${base} - ${chargerSkuName}` : base;

/**
 * Job SAVE_INVOICE_PDF (ref = the tax invoice's zoho document id; the old SAVE_PDF name runs it too): Zoho's PDF
 * saved under zoho/invoice/<FY>/<zoho_number>.pdf, then the receipt is queued.
 */
export async function saveInvoicePdf(invoiceId: string) {
  const inv = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: invoiceId } });
  if (!inv.zohoId) {
    // Rows queued before Step 6c: create the tax invoice first (it queues the rest).
    if (inv.paymentAllocationId) await enqueueJob(prisma, 'CREATE_TAX_INVOICE', inv.paymentAllocationId);
    return;
  }
  if (!inv.pdfPath) {
    const pdf = await zoho().getInvoicePdf(inv.zohoId);
    const fy = financialYear(inv.documentDate ?? inv.createdAt);
    const { relPath, sha256 } = await saveFile(`zoho/invoice/${fy}/${(inv.zohoNumber ?? inv.publicId).replace(/[/\\ ]/g, '-')}.pdf`, pdf);
    await prisma.$transaction([
      prisma.zohoDocument.update({ where: { id: invoiceId }, data: { pdfPath: relPath, sha256, lastError: null } }),
      prisma.auditLog.create({ data: { action: 'INVOICE_PDF_SAVED', entityType: 'zoho_document', entityId: invoiceId, after: { pdfPath: relPath, sha256, source: 'zoho' } } }),
    ]);
  }
  if (inv.paymentAllocationId) await enqueueJob(prisma, 'SEND_RECEIPT', inv.paymentAllocationId);
}

/**
 * Job SEND_RECEIPT (ref = allocation id). Queued twice per paid request: right after the PDF is saved,
 * and as a fallback 30 min after payment. Rules:
 * - invoice PDF ready, receipt not sent  -> reply in the booking's thread with the PDF;
 * - not ready, 30 min passed, nothing sent -> reply "payment received" (invoice follows later);
 * - otherwise do nothing.
 * An advisory lock per allocation keeps the two jobs from both sending. A bulk payment sends one receipt
 * per request, each in its own booking's thread.
 */
export async function sendReceipt(ref: string) {
  const allocationId = await resolveAllocationId(ref);
  if (!allocationId) return;
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`receipt:${allocationId}`}))`;
      const a = await tx.paymentAllocation.findUniqueOrThrow({
        where: { id: allocationId },
        include: { zohoDocuments: { where: { type: 'INVOICE' }, orderBy: { createdAt: 'asc' }, take: 1 }, payment: true, paymentRequest: true, bookingStage: { include: { booking: { include: { dealer: true } } } } },
      });
      const r = a.paymentRequest;
      const invoice = a.zohoDocuments[0] ?? null;
      if (!r) return;
      const sent = await tx.emailLog.findMany({ where: { paymentRequestId: r.id, template: { in: ['RECEIPT', 'PAYMENT_RECEIVED'] }, status: 'SENT' }, select: { template: true } });
      if (sent.some((s) => s.template === 'RECEIPT')) return;

      const b = a.bookingStage.booking;
      const vars = { stage: STAGE_LABEL[a.bookingStage.stage], amount: formatInr(toPaise(a.amountPaise)), invoice_number: invoice ? invoiceLabel(invoice) : '' };
      const refs = { paymentRequestId: r.id, invoiceId: invoice?.id };
      if (invoice?.pdfPath) {
        const pdf = await readStored(invoice.pdfPath);
        await sendBookingEmail({
          bookingId: b.id,
          template: 'RECEIPT',
          vars,
          refs,
          attachments: [{ filename: `${invoiceLabel(invoice).replace(/[/\\ ]/g, '-')}.pdf`, content: pdf, contentType: 'application/pdf' }],
        });
        return;
      }
      const paidAt = (a.payment.capturedAt ?? a.payment.createdAt).getTime();
      if (Date.now() - paidAt >= RECEIPT_GRACE_MS && !sent.some((s) => s.template === 'PAYMENT_RECEIVED')) {
        await sendBookingEmail({ bookingId: b.id, template: 'PAYMENT_RECEIVED', vars, refs });
      }
    },
    { timeout: 90_000 },
  );
}

/** Retry for a FAILED or stuck tax invoice: queue the first step that is not done yet. */
export async function retryInvoice(invoiceId: string) {
  const inv = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: invoiceId } });
  const alloc = inv.paymentAllocationId;
  if (!alloc) return;
  const paid = await prisma.zohoDocument.count({ where: { type: 'CUSTOMER_PAYMENT', paymentAllocationId: alloc, zohoId: { not: null } } });
  await prisma.$transaction(async (tx) => {
    await tx.zohoDocument.update({ where: { id: invoiceId }, data: { status: inv.zohoId ? inv.status : 'PENDING', lastError: null } });
    if (!inv.zohoId || inv.status !== 'CREATED') await enqueueJob(tx, 'CREATE_TAX_INVOICE', alloc);
    else if (!paid) await enqueueJob(tx, 'RECORD_ZOHO_PAYMENT', alloc);
    else if (!inv.pdfPath) await enqueueJob(tx, 'SAVE_INVOICE_PDF', inv.id);
    else await enqueueJob(tx, 'SEND_RECEIPT', alloc);
  });
}
