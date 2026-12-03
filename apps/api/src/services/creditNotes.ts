import type { Prisma, ZohoDocument, ZohoDocumentType } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { financialYear, istDate } from '../lib/fy.js';
import { toPaise } from '../lib/money.js';
import { getAccountingRules, salesReturnOnRefund } from './accountingRules.js';
import { ZOHO_PAYMENT_MODE, invoiceLabel, invoiceOfAllocation } from './invoices.js';
import { enqueueJob } from './jobs.js';
import { salesDocFor, zohoSetupFor } from './quotes.js';
import { saveFile } from './storage.js';
import { ZohoError, zoho, type ZohoDoc } from './zoho/index.js';

/**
 * Refund documents in Zoho Books (Step 6d), per refund:
 *  on initiation: CREATE_SALES_RETURN (if ON for the OEM + stage) → CREATE_CREDIT_NOTE → SAVE_CREDIT_NOTE_PDF;
 *  on PROCESSED:  RECORD_CREDIT_NOTE_REFUND; the REFUND_PROCESSED email carries the credit note PDF.
 * Every create is looked up by reference first (refund public_id, Razorpay refund ID), so retries never duplicate.
 */

const loadRefund = (refundId: string) =>
  prisma.refund.findUniqueOrThrow({
    where: { id: refundId },
    include: {
      payment: { include: { batch: { select: { oemId: true, dealerId: true, publicId: true } } } },
      allocation: {
        include: {
          paymentRequest: true,
          bookingStage: { include: { booking: { include: { dealer: true, oem: { select: { name: true } }, chargerSku: { select: { modelName: true, skuCode: true } } } } } },
        },
      },
    },
  });
type RefundRow = Awaited<ReturnType<typeof loadRefund>>;

export const refundDoc = (refundId: string, type: ZohoDocumentType) => prisma.zohoDocument.findFirst({ where: { refundId, type }, orderBy: { createdAt: 'desc' } });

/** When the refund was sent to Razorpay (its initiation), else now. Credit note date = this, in IST. */
async function initiatedAt(refundId: string) {
  const a = await prisma.auditLog.findFirst({ where: { action: 'REFUND_SUBMITTED', entityId: refundId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  return a?.createdAt ?? new Date();
}

/** A SKIPPED row says why a document is not created (bulk excess, invoice not in Zoho, Zoho refused). */
async function skip(r: RefundRow, type: ZohoDocumentType, reason: string, invoice: ZohoDocument | null) {
  const existing = await refundDoc(r.id, type);
  if (existing && existing.status !== 'PENDING') return existing;
  if (existing) return prisma.zohoDocument.update({ where: { id: existing.id }, data: { status: 'SKIPPED', lastError: reason.slice(0, 1000) } });
  const oemId = invoice?.oemId ?? r.allocation?.bookingStage.booking.oemId ?? r.payment.batch?.oemId;
  const dealerId = invoice?.dealerId ?? r.allocation?.bookingStage.booking.dealerId ?? r.payment.batch?.dealerId;
  if (!oemId || !dealerId) return null;
  return prisma.$transaction(async (tx) => {
    const row = await tx.zohoDocument.create({
      data: { type, status: 'SKIPPED', amountPaise: r.amountPaise, oemId, dealerId, bookingId: invoice?.bookingId ?? null, bookingStageId: invoice?.bookingStageId ?? null, paymentId: r.paymentId, paymentAllocationId: r.allocationId, refundId: r.id, parentDocumentId: invoice?.id ?? null, referenceNumber: r.publicId, lastError: reason.slice(0, 1000) },
    });
    await tx.auditLog.create({ data: { action: `${type}_SKIPPED`, entityType: 'zoho_document', entityId: row.id, after: { refundId: r.id, reason } } });
    return row;
  });
}

/** The refunded tax invoice in Zoho, or why there is none (permanent) / null when it is just not ready yet. */
async function invoiceFor(r: RefundRow): Promise<{ invoice: ZohoDocument } | { skip: string; invoice: ZohoDocument | null } | null> {
  if (!r.allocationId) return { skip: 'Refund of bulk-payment excess: it was never invoiced', invoice: null };
  const inv = await invoiceOfAllocation(r.allocationId);
  if (!inv) return null;
  if ((inv.rawResponse as { legacyInvoiceNumber?: string } | null)?.legacyInvoiceNumber && !inv.zohoId) return { skip: `Invoice ${invoiceLabel(inv)} is from the retired series and not in Zoho`, invoice: inv };
  if (!inv.zohoId || inv.status !== 'CREATED') return null;
  return { invoice: inv };
}

/** Same line as the invoice (item, tax, place of supply) for the refunded amount; taxable value in proportion. */
async function refundLine(r: RefundRow, invoice: ZohoDocument, referenceNumber: string, date: Date) {
  const a = r.allocation!;
  const booking = a.bookingStage.booking;
  const setup = await zohoSetupFor(prisma, { oemId: booking.oemId, stage: a.bookingStage.stage, dealer: booking.dealer });
  if (!setup.ok) throw new ZohoError(setup.message, 422, null, null, false);
  const amount = toPaise(r.amountPaise);
  const invTotal = toPaise(invoice.amountPaise);
  const taxable = invTotal > 0 ? Math.round((amount * toPaise(invoice.taxablePaise)) / invTotal) : amount;
  return salesDocFor({ stage: a.bookingStage.stage, booking, setup, gstMode: a.paymentRequest?.gstMode ?? 'INCLUSIVE', amountPaise: amount, taxablePaise: taxable, referenceNumber, date });
}

/** Inserts the row for a document Zoho created, linked to the refund and its invoice. */
async function saveDoc(r: RefundRow, invoice: ZohoDocument, type: ZohoDocumentType, doc: ZohoDoc, parentId: string, action: string) {
  // A row left SKIPPED or PENDING by an earlier attempt is filled in, not duplicated.
  const earlier = await prisma.zohoDocument.findFirst({ where: { refundId: r.id, type, zohoId: null }, select: { id: true } });
  return prisma.$transaction(async (tx) => {
    if (earlier) await tx.zohoDocument.delete({ where: { id: earlier.id } });
    const row = await tx.zohoDocument.create({
      data: {
        type,
        status: 'CREATED',
        zohoId: doc.id,
        zohoNumber: doc.number || null,
        zohoStatus: doc.status || null,
        documentDate: doc.date ? new Date(`${doc.date}T00:00:00Z`) : istDate(new Date()),
        amountPaise: BigInt(doc.totalPaise),
        taxablePaise: BigInt(doc.subTotalPaise),
        ...(invoice.igstPaise > 0n ? { igstPaise: BigInt(doc.taxTotalPaise) } : { cgstPaise: BigInt(Math.floor(doc.taxTotalPaise / 2)), sgstPaise: BigInt(doc.taxTotalPaise - Math.floor(doc.taxTotalPaise / 2)) }),
        oemId: invoice.oemId,
        dealerId: invoice.dealerId,
        bookingId: invoice.bookingId,
        bookingStageId: invoice.bookingStageId,
        paymentRequestId: invoice.paymentRequestId,
        paymentId: r.paymentId,
        paymentAllocationId: r.allocationId,
        refundId: r.id,
        parentDocumentId: parentId,
        referenceNumber: doc.referenceNumber ?? r.publicId,
        rawResponse: doc.raw as Prisma.InputJsonValue,
      },
    });
    await tx.auditLog.create({ data: { action, entityType: 'zoho_document', entityId: row.id, after: { refundId: r.id, number: row.zohoNumber, zohoId: row.zohoId, amountPaise: doc.totalPaise } } });
    return row;
  });
}

const retryable = (e: unknown) => (e instanceof ZohoError ? e.retryable : true);

/**
 * Retry of a refund's Zoho documents (Refunds screen): rows that were skipped because Zoho refused, or failed, are
 * tried again; a skip for a structural reason (bulk excess, invoice not in Zoho) stays. Then the steps are queued.
 */
export async function retryRefundDocuments(refundId: string) {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId }, select: { id: true, status: true } });
  await prisma.$transaction(async (tx) => {
    await tx.zohoDocument.updateMany({ where: { refundId, zohoId: null, OR: [{ status: 'FAILED' }, { status: 'SKIPPED', lastError: { startsWith: 'Zoho refused' } }] }, data: { status: 'PENDING' } });
    await enqueueJob(tx, 'CREATE_SALES_RETURN', refundId);
    if (r.status === 'PROCESSED') {
      await enqueueJob(tx, 'RECORD_CREDIT_NOTE_REFUND', refundId);
      await enqueueJob(tx, 'SEND_REFUND_PROCESSED', refundId);
    }
  });
}

/** Job CREATE_SALES_RETURN (ref = refund id). Skipped when the setting is OFF; a Zoho refusal is SKIPPED with the reason. */
export async function createSalesReturn(refundId: string): Promise<void> {
  const r = await loadRefund(refundId);
  if (r.status !== 'PROCESSING' && r.status !== 'PROCESSED' && r.status !== 'FAILED') return;
  const target = await invoiceFor(r);
  if (!target) throw new Error('The tax invoice is not in Zoho yet'); // retried with backoff
  const done = async () => {
    await enqueueJob(prisma, 'CREATE_CREDIT_NOTE', r.id);
  };
  if ('skip' in target) {
    await skip(r, 'SALES_RETURN', target.skip, target.invoice);
    return done();
  }
  const inv = target.invoice;
  const rules = await getAccountingRules();
  if (!salesReturnOnRefund(rules, inv.oemId, r.allocation!.bookingStage.stage)) return done();
  if (await prisma.zohoDocument.count({ where: { refundId: r.id, type: 'SALES_RETURN', status: { not: 'PENDING' } } })) return done();
  try {
    const date = await initiatedAt(r.id);
    const found = await zoho().findSalesReturnByReference(r.publicId);
    const doc = found ?? (await zoho().createSalesReturn({ invoiceId: inv.zohoId!, date, referenceNumber: r.publicId, lines: (await refundLine(r, inv, r.publicId, date)).lines }));
    await saveDoc(r, inv, 'SALES_RETURN', doc, inv.id, 'SALES_RETURN_CREATED');
  } catch (e) {
    if (retryable(e)) throw e;
    // e.g. Zoho does not take a sales return for this item type: skip it, the credit note still follows.
    await skip(r, 'SALES_RETURN', `Zoho refused the sales return: ${e instanceof Error ? e.message : String(e)}`, inv);
  }
  return done();
}

/**
 * Job CREATE_CREDIT_NOTE (ref = refund id; the pre-6d job of this name runs it too): a credit note against the
 * tax invoice for the refunded amount, dated the refund initiation (IST), reference = refund public_id.
 * Zoho's total must equal the refund. Then its PDF is saved, and the refund entry follows once PROCESSED.
 */
export async function createCreditNote(refundId: string) {
  const r = await loadRefund(refundId);
  if (r.status !== 'PROCESSING' && r.status !== 'PROCESSED' && r.status !== 'FAILED') return;
  let cn = await refundDoc(r.id, 'CREDIT_NOTE');
  if (!cn || (!cn.zohoId && cn.status !== 'SKIPPED')) {
    const target = await invoiceFor(r);
    if (!target) throw new Error('The tax invoice is not in Zoho yet');
    if ('skip' in target) {
      await skip(r, 'CREDIT_NOTE', target.skip, target.invoice);
      return;
    }
    const inv = target.invoice;
    try {
      const date = await initiatedAt(r.id);
      const found = await zoho().findCreditNoteByReference(r.publicId);
      const doc = found ?? (await zoho().createCreditNoteForInvoice({ ...(await refundLine(r, inv, r.publicId, date)), invoiceId: inv.zohoId! }));
      cn = await saveDoc(r, inv, 'CREDIT_NOTE', doc, inv.id, 'CREDIT_NOTE_CREATED');
      if (doc.totalPaise !== toPaise(r.amountPaise)) {
        const msg = `Zoho credit note ${doc.number} total ${doc.totalPaise} paise differs from the refund ${toPaise(r.amountPaise)} paise`;
        await prisma.zohoDocument.update({ where: { id: cn.id }, data: { status: 'FAILED', lastError: msg } });
        console.error(`[credit note] ${msg}`);
        return;
      }
    } catch (e) {
      if (retryable(e)) throw e;
      await skip(r, 'CREDIT_NOTE', `Zoho refused the credit note: ${e instanceof Error ? e.message : String(e)}`, inv);
      return;
    }
  }
  if (cn.status === 'SKIPPED' || cn.status === 'FAILED') return;
  await enqueueJob(prisma, 'SAVE_CREDIT_NOTE_PDF', cn.id);
  if (r.status === 'PROCESSED') await enqueueJob(prisma, 'RECORD_CREDIT_NOTE_REFUND', r.id);
}

/** Job SAVE_CREDIT_NOTE_PDF (ref = credit note document id): Zoho's PDF; a PROCESSED refund's email can now carry it. */
export async function saveCreditNotePdf(docId: string) {
  const cn = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: docId }, include: { refund: { select: { id: true, status: true } } } });
  if (!cn.zohoId) return;
  if (!cn.pdfPath) {
    const pdf = await zoho().getCreditNotePdf(cn.zohoId);
    const { relPath, sha256 } = await saveFile(`zoho/credit_note/${financialYear(cn.documentDate ?? cn.createdAt)}/${(cn.zohoNumber ?? cn.publicId).replace(/[/\\ ]/g, '-')}.pdf`, pdf);
    await prisma.$transaction([
      prisma.zohoDocument.update({ where: { id: cn.id }, data: { pdfPath: relPath, sha256, lastError: null } }),
      prisma.auditLog.create({ data: { action: 'CREDIT_NOTE_PDF_SAVED', entityType: 'zoho_document', entityId: cn.id, after: { pdfPath: relPath, sha256 } } }),
    ]);
  }
  if (cn.refund?.status === 'PROCESSED') await enqueueJob(prisma, 'SEND_REFUND_PROCESSED', cn.refund.id);
}

/**
 * Job RECORD_CREDIT_NOTE_REFUND (ref = refund id): only for a PROCESSED refund, the refund recorded on the credit
 * note in Zoho (amount, processed date, mode Razorpay, reference = Razorpay refund ID). A refund that FAILED at
 * Razorpay gets none (reconciliation flags the credit note). Waits quietly if the credit note is not there yet:
 * creating it queues this job again.
 */
export async function recordCreditNoteRefund(refundId: string) {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  if (r.status !== 'PROCESSED' || !r.razorpayRefundId) return;
  const cn = await refundDoc(r.id, 'CREDIT_NOTE');
  if (!cn?.zohoId || cn.status !== 'CREATED') return;
  if (await prisma.zohoDocument.count({ where: { refundId: r.id, type: 'CREDIT_NOTE_REFUND', zohoId: { not: null } } })) return;
  const date = r.processedAt ?? new Date();
  const accountId = (await getAccountingRules()).zohoDepositAccountId;
  if (!accountId) {
    // Zoho records a refund only from a bank, cash or clearing account; nothing to retry until it is set.
    await prisma.zohoDocument.update({ where: { id: cn.id }, data: { lastError: 'Refund entry: set the Zoho deposit account in Company & GST → Accounting rules, then Retry Zoho' } });
    return;
  }
  let doc: ZohoDoc;
  try {
    doc =
      (await zoho().findCreditNoteRefund(cn.zohoId, r.razorpayRefundId)) ??
      (await zoho().refundCreditNote(cn.zohoId, { amountPaise: toPaise(r.amountPaise), date, paymentMode: ZOHO_PAYMENT_MODE, accountId, referenceNumber: r.razorpayRefundId }));
  } catch (e) {
    await prisma.zohoDocument.update({ where: { id: cn.id }, data: { lastError: `Refund entry: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000) } });
    if (retryable(e)) throw e;
    return;
  }
  await prisma.$transaction(async (tx) => {
    const row = await tx.zohoDocument.create({
      data: {
        type: 'CREDIT_NOTE_REFUND',
        status: 'CREATED',
        zohoId: doc.id,
        zohoNumber: doc.number || null,
        zohoStatus: doc.status || null,
        documentDate: istDate(date),
        amountPaise: r.amountPaise,
        oemId: cn.oemId,
        dealerId: cn.dealerId,
        bookingId: cn.bookingId,
        bookingStageId: cn.bookingStageId,
        paymentRequestId: cn.paymentRequestId,
        paymentId: r.paymentId,
        paymentAllocationId: r.allocationId,
        refundId: r.id,
        parentDocumentId: cn.id,
        referenceNumber: r.razorpayRefundId,
        rawResponse: doc.raw as Prisma.InputJsonValue,
      },
    });
    await tx.zohoDocument.update({ where: { id: cn.id }, data: { lastError: null } });
    await tx.auditLog.create({ data: { action: 'CREDIT_NOTE_REFUND_RECORDED', entityType: 'zoho_document', entityId: row.id, after: { refundId: r.id, creditNote: cn.zohoNumber, razorpayRefundId: r.razorpayRefundId, amountPaise: toPaise(r.amountPaise) } } });
  });
}

/** Prisma select for a refund's Zoho documents (lists and detail screens). */
export const REFUND_DOCS_SELECT = { select: { id: true, type: true, zohoNumber: true, status: true, pdfPath: true, lastError: true, documentDate: true } } as const;
type DocRow = { id: string; type: ZohoDocumentType; zohoNumber: string | null; status: string; pdfPath: string | null; lastError: string | null; documentDate: Date | null };
const one = (docs: DocRow[], type: ZohoDocumentType) => {
  const d = docs.find((x) => x.type === type);
  return d ? { id: d.id, number: d.zohoNumber, status: d.status, hasPdf: !!d.pdfPath, error: d.lastError, date: d.documentDate } : null;
};
/** Sales return, credit note and refund entry of a refund, for the API. */
export const refundDocsView = (docs: DocRow[]) => ({ salesReturn: one(docs, 'SALES_RETURN'), creditNote: one(docs, 'CREDIT_NOTE'), refundEntry: one(docs, 'CREDIT_NOTE_REFUND') });
