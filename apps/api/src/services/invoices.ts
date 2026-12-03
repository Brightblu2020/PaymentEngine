import type { StageType } from '@prisma/client';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/db.js';
import { financialYear, istDate } from '../lib/fy.js';
import { toPaise } from '../lib/money.js';
import { invoiceSkuText } from './charger-sku.mapper.js';
import { formatInr } from './email.js';
import { sendBookingEmail } from './emailThread.js';
import { gstBreakdown } from './gst.js';
import { companyStateCode, dealerStateCode, getCompany, getGstRules, splitGst } from './company.js';
import { enqueueJob } from './jobs.js';
import { STAGE_LABEL } from './paymentRequests.js';
import { readStored, saveFile } from './storage.js';

const RECEIPT_GRACE_MS = 30 * 60 * 1000;
const inr = (paise: number) => `Rs. ${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(paise / 100)}`;

/**
 * Jobs CREATE_INVOICE and SEND_RECEIPT take an allocation id (one paid request). Jobs queued before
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
 * Job CREATE_INVOICE (ref = allocation id). Idempotent: one tax invoice row per allocation (advisory lock).
 * Numbers come only from Zoho (Step 6a); until Step 6c creates it in Zoho from the quote, the row stays
 * PENDING with no number and the PDF is a placeholder.
 */
export async function createInvoiceForPayment(ref: string) {
  const allocationId = await resolveAllocationId(ref);
  if (!allocationId) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${allocationId}`}))`;
    if (await invoiceOfAllocation(allocationId, tx)) return;
    const a = await tx.paymentAllocation.findUniqueOrThrow({
      where: { id: allocationId },
      include: { payment: true, paymentRequest: true, bookingStage: { include: { booking: { include: { dealer: true } } } } },
    });
    if (a.payment.status === 'FAILED') return;
    const booking = a.bookingStage.booking;
    const total = toPaise(a.amountPaise);
    const req = a.paymentRequest;
    // Use the GST snapshot saved on the request; fall back to the stage settings.
    const taxable =
      req?.taxablePaise != null && toPaise(req.amountPaise) === total
        ? toPaise(req.taxablePaise)
        : gstBreakdown(total, Number(req?.gstRate ?? a.bookingStage.gstRate), 'INCLUSIVE').taxablePaise;
    const dealer = booking.dealer;
    const split = splitGst(total - taxable, dealerStateCode(dealer), await companyStateCode(tx));
    const paidAt = a.payment.capturedAt ?? a.payment.createdAt;

    const inv = await tx.zohoDocument.create({
      data: {
        type: 'INVOICE',
        status: 'PENDING',
        documentDate: istDate(paidAt),
        amountPaise: BigInt(total),
        taxablePaise: BigInt(taxable),
        cgstPaise: BigInt(split.cgstPaise),
        sgstPaise: BigInt(split.sgstPaise),
        igstPaise: BigInt(split.igstPaise),
        oemId: booking.oemId,
        dealerId: dealer.id,
        bookingId: booking.id,
        bookingStageId: a.bookingStageId,
        paymentRequestId: req?.id ?? null,
        paymentId: a.paymentId,
        paymentAllocationId: allocationId,
        referenceNumber: req?.publicId ?? null,
      },
    });
    await tx.auditLog.create({ data: { action: 'INVOICE_CREATED', entityType: 'zoho_document', entityId: inv.id, after: { type: 'INVOICE', paymentId: a.paymentId, allocationId, totalPaise: total, referenceNumber: inv.referenceNumber } } });
    await enqueueJob(tx, 'SAVE_PDF', inv.id);
  });
}

/** Invoice line text. The Installation Kit line names the charger (SKU); the Survey line does not. */
export const invoiceLineDescription = (stage: StageType, base: string, chargerSkuName: string | null | undefined) =>
  stage === 'INSTALLATION_KIT' && chargerSkuName ? `${base} - ${chargerSkuName}` : base;

/** Placeholder PDF until Step 6c creates the tax invoice in Zoho and uses Zoho's PDF. */
async function renderInvoicePdf(invoiceId: string): Promise<Buffer> {
  const inv = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: invoiceId }, include: { oem: true, dealer: true, bookingStage: { include: { booking: { include: { chargerSku: true } } } }, payment: true } });
  if (!inv.bookingStage || !inv.payment) throw new Error(`Tax invoice ${invoiceId} has no stage or payment`);
  const stageRow = inv.bookingStage;
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  doc.fontSize(18).text('TAX INVOICE', { align: 'right' }).moveDown(0.2);
  doc.fontSize(10).fillColor('#b45309').text('PLACEHOLDER - final invoice will come from Zoho Books', { align: 'right' }).fillColor('black').moveDown();
  const company = await getCompany();
  const rules = await getGstRules();
  doc.fontSize(12).text(company.legalName || 'BrightBlu Charging Private Limited').fontSize(10);
  if (company.gstin) doc.text(`GSTIN: ${company.gstin}  PAN: ${company.pan}`);
  if (company.address) doc.text([company.address, company.city, company.pincode].filter(Boolean).join(', '));
  doc.text(`State: ${company.stateName} (${company.stateCode})  Reverse charge: No`).moveDown();
  doc.text(`Invoice number: ${invoiceLabel(inv)}`).text(`Date: ${(inv.documentDate ?? inv.createdAt).toISOString().slice(0, 10)}`).text(`Reference: ${inv.referenceNumber ?? '-'}`).text(`Booking: ${stageRow.booking.oemBookingId} (${stageRow.booking.publicId}) • OEM: ${inv.oem.name}`).moveDown();
  doc.fontSize(11).text('Bill to').fontSize(10).text(inv.dealer.name).text(inv.dealer.billingAddress ?? '').text(`GSTIN: ${inv.dealer.gstin ?? '-'}`).text(`State: ${inv.dealer.state ?? '-'}`).moveDown();
  const line = (k: string, v: string) => doc.text(k, { continued: true }).text(v, { align: 'right' });
  const stg = stageRow.stage;
  line(`${invoiceLineDescription(stg, rules.lineDescription[stg], invoiceSkuText(stageRow.booking.chargerSku))}${rules.sac[stg] ? ` (SAC ${rules.sac[stg]})` : ''} - booking ${stageRow.booking.oemBookingId}${stageRow.booking.customerName ? ` (customer: ${stageRow.booking.customerName})` : ''}`, '');
  line('Taxable value', inr(toPaise(inv.taxablePaise)));
  if (toPaise(inv.igstPaise) > 0) line('IGST 18%', inr(toPaise(inv.igstPaise)));
  else {
    line('CGST 9%', inr(toPaise(inv.cgstPaise)));
    line('SGST 9%', inr(toPaise(inv.sgstPaise)));
  }
  doc.moveDown(0.5).fontSize(12);
  line('Total', inr(toPaise(inv.amountPaise)));
  doc.moveDown().fontSize(9).fillColor('#6b7280').text(`Razorpay payment ${inv.payment.razorpayPaymentId}`);
  doc.end();
  return done;
}

/** Job SAVE_PDF (ref = zoho document id of the tax invoice). Saved under zoho/invoice/<FY>/. */
export async function saveInvoicePdf(invoiceId: string) {
  const inv = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: invoiceId } });
  const pdf = await renderInvoicePdf(invoiceId);
  const fy = financialYear(inv.documentDate ?? inv.createdAt);
  const { relPath, sha256 } = await saveFile(`zoho/invoice/${fy}/${(inv.zohoNumber ?? inv.publicId).replace(/[/\\]/g, '-')}.pdf`, pdf);
  await prisma.$transaction(async (tx) => {
    await tx.zohoDocument.update({ where: { id: invoiceId }, data: { pdfPath: relPath, sha256, lastError: null } });
    await tx.auditLog.create({ data: { action: 'INVOICE_PDF_SAVED', entityType: 'zoho_document', entityId: invoiceId, after: { pdfPath: relPath, sha256, source: inv.zohoId ? 'zoho' : 'placeholder' } } });
    if (inv.paymentAllocationId) await enqueueJob(tx, 'SEND_RECEIPT', inv.paymentAllocationId);
  });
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

/** Retry for a FAILED or stuck tax invoice: queue whatever step is missing. */
export async function retryInvoice(invoiceId: string) {
  const inv = await prisma.zohoDocument.findUniqueOrThrow({ where: { id: invoiceId } });
  await prisma.$transaction(async (tx) => {
    await tx.zohoDocument.update({ where: { id: invoiceId }, data: { status: 'PENDING', lastError: null } });
    if (inv.pdfPath && inv.paymentAllocationId) await enqueueJob(tx, 'SEND_RECEIPT', inv.paymentAllocationId);
    else await enqueueJob(tx, 'SAVE_PDF', inv.id);
  });
}
