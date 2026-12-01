import type { StageType } from '@prisma/client';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/db.js';
import { toPaise } from '../lib/money.js';
import { invoiceSkuText } from './charger-sku.mapper.js';
import { formatInr } from './email.js';
import { sendBookingEmail } from './emailThread.js';
import { gstBreakdown } from './gst.js';
import { nextInvoiceNumber } from './invoiceNumber.js';
import { companyStateCode, dealerStateCode, getCompany, getGstRules, splitGst } from './company.js';
import { enqueueJob } from './jobs.js';
import { STAGE_LABEL } from './paymentRequests.js';
import { readStored, saveFile } from './storage.js';
import { zoho } from './zoho/index.js';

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

/** Job CREATE_INVOICE (ref = allocation id). Idempotent: one invoice per allocation, from the booking's OEM series. */
export async function createInvoiceForPayment(ref: string) {
  const allocationId = await resolveAllocationId(ref);
  if (!allocationId) return;
  const invoiceId = await prisma.$transaction(async (tx) => {
    const existing = await tx.invoice.findUnique({ where: { allocationId } });
    if (existing) return existing.status === 'PENDING' && !existing.zohoInvoiceId ? existing.id : null;
    const a = await tx.paymentAllocation.findUniqueOrThrow({
      where: { id: allocationId },
      include: { payment: true, paymentRequest: true, bookingStage: { include: { booking: { include: { dealer: true } } } } },
    });
    if (a.payment.status === 'FAILED') return null;
    const oemId = a.bookingStage.booking.oemId;
    const total = toPaise(a.amountPaise);
    const req = a.paymentRequest;
    // Use the GST snapshot saved on the request; fall back to the stage settings.
    const taxable =
      req?.taxablePaise != null && toPaise(req.amountPaise) === total
        ? toPaise(req.taxablePaise)
        : gstBreakdown(total, Number(req?.gstRate ?? a.bookingStage.gstRate), 'INCLUSIVE').taxablePaise;
    const dealer = a.bookingStage.booking.dealer;
    const split = splitGst(total - taxable, dealerStateCode(dealer), await companyStateCode(tx));
    const num = await nextInvoiceNumber(tx, a.payment.capturedAt ?? a.payment.createdAt, oemId);

    const inv = await tx.invoice.create({
      data: {
        invoiceNumber: num.invoiceNumber,
        oemId,
        fy: num.fy,
        seq: num.seq,
        bookingStageId: a.bookingStageId,
        paymentId: a.paymentId,
        allocationId,
        dealerId: dealer.id,
        taxablePaise: BigInt(taxable),
        cgstPaise: BigInt(split.cgstPaise),
        sgstPaise: BigInt(split.sgstPaise),
        igstPaise: BigInt(split.igstPaise),
        totalPaise: BigInt(total),
        status: 'PENDING',
        formatVersion: num.formatVersion,
      },
    });
    await tx.auditLog.create({ data: { action: 'INVOICE_CREATED', entityType: 'invoice', entityId: inv.id, after: { invoiceNumber: inv.invoiceNumber, paymentId: a.paymentId, allocationId, totalPaise: total, formatVersion: num.formatVersion } } });
    await enqueueJob(tx, 'SAVE_PDF', inv.id);
    return inv.id;
  });
  if (invoiceId) await pushInvoiceToZoho(invoiceId);
}

/** Invoice line text. The Installation Kit line names the charger (SKU); the Survey line does not. */
export const invoiceLineDescription = (stage: StageType, base: string, chargerSkuName: string | null | undefined) =>
  stage === 'INSTALLATION_KIT' && chargerSkuName ? `${base} - ${chargerSkuName}` : base;

/** Creates the invoice in Zoho Books through the adapter. Mock: no-op, invoice stays PENDING. */
async function pushInvoiceToZoho(invoiceId: string) {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { oem: true, dealer: true, payment: true, allocation: true, bookingStage: { include: { booking: { include: { chargerSku: true } } } } } });
  const { zohoInvoiceId } = await zoho().createInvoice({
    invoiceNumber: inv.invoiceNumber,
    date: inv.createdAt,
    oem: { name: inv.oem.name, code: inv.oem.code, invoiceClientCode: inv.oem.invoiceClientCode },
    dealer: { name: inv.dealer.name, gstin: inv.dealer.gstin, state: inv.dealer.state, emails: inv.dealer.emails },
    lineDescription: invoiceLineDescription(inv.bookingStage.stage, `${inv.oem.name} ${STAGE_LABEL[inv.bookingStage.stage]} - booking ${inv.bookingStage.booking.oemBookingId}`, invoiceSkuText(inv.bookingStage.booking.chargerSku)),
    taxablePaise: toPaise(inv.taxablePaise),
    cgstPaise: toPaise(inv.cgstPaise),
    sgstPaise: toPaise(inv.sgstPaise),
    igstPaise: toPaise(inv.igstPaise),
    totalPaise: toPaise(inv.totalPaise),
    payment: { razorpayPaymentId: inv.payment.razorpayPaymentId, amountPaise: toPaise(inv.allocation.amountPaise), date: inv.payment.capturedAt ?? inv.payment.createdAt },
  });
  if (zohoInvoiceId) {
    await prisma.$transaction([
      prisma.invoice.update({ where: { id: invoiceId }, data: { zohoInvoiceId, status: 'CREATED', lastError: null } }),
      prisma.auditLog.create({ data: { action: 'INVOICE_SYNCED_TO_ZOHO', entityType: 'invoice', entityId: invoiceId, after: { zohoInvoiceId } } }),
    ]);
  }
}

/** Placeholder PDF until Zoho provides the real one (Step 4). */
async function renderInvoicePdf(invoiceId: string): Promise<Buffer> {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { oem: true, dealer: true, bookingStage: { include: { booking: { include: { chargerSku: true } } } }, payment: true } });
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
  doc.text(`Invoice number: ${inv.invoiceNumber}`).text(`Date: ${inv.createdAt.toISOString().slice(0, 10)}`).text(`Booking: ${inv.bookingStage.booking.oemBookingId} (${inv.bookingStage.booking.publicId}) • OEM: ${inv.oem.name}`).moveDown();
  doc.fontSize(11).text('Bill to').fontSize(10).text(inv.dealer.name).text(inv.dealer.billingAddress ?? '').text(`GSTIN: ${inv.dealer.gstin ?? '-'}`).text(`State: ${inv.dealer.state ?? '-'}`).moveDown();
  const line = (k: string, v: string) => doc.text(k, { continued: true }).text(v, { align: 'right' });
  const stg = inv.bookingStage.stage;
  line(`${invoiceLineDescription(stg, rules.lineDescription[stg], invoiceSkuText(inv.bookingStage.booking.chargerSku))}${rules.sac[inv.bookingStage.stage] ? ` (SAC ${rules.sac[inv.bookingStage.stage]})` : ''} - booking ${inv.bookingStage.bookingId}${inv.bookingStage.booking.customerName ? ` (customer: ${inv.bookingStage.booking.customerName})` : ''}`, '');
  line('Taxable value', inr(toPaise(inv.taxablePaise)));
  if (toPaise(inv.igstPaise) > 0) line('IGST 18%', inr(toPaise(inv.igstPaise)));
  else {
    line('CGST 9%', inr(toPaise(inv.cgstPaise)));
    line('SGST 9%', inr(toPaise(inv.sgstPaise)));
  }
  doc.moveDown(0.5).fontSize(12);
  line('Total', inr(toPaise(inv.totalPaise)));
  doc.moveDown().fontSize(9).fillColor('#6b7280').text(`Razorpay payment ${inv.payment.razorpayPaymentId}`);
  doc.end();
  return done;
}

/** Job SAVE_PDF (ref = invoice id). */
export async function saveInvoicePdf(invoiceId: string) {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const pdf = (await zoho().fetchInvoicePdf(inv.zohoInvoiceId)) ?? (await renderInvoicePdf(invoiceId));
  const { relPath, sha256 } = await saveFile(`invoices/${inv.fy}/${inv.invoiceNumber.replace(/\//g, '-')}.pdf`, pdf);
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({ where: { id: invoiceId }, data: { pdfPath: relPath, pdfSha256: sha256, lastError: null } });
    await tx.auditLog.create({ data: { action: 'INVOICE_PDF_SAVED', entityType: 'invoice', entityId: invoiceId, after: { pdfPath: relPath, sha256, source: inv.zohoInvoiceId ? 'zoho' : 'placeholder' } } });
    await enqueueJob(tx, 'SEND_RECEIPT', inv.allocationId);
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
        include: { invoice: true, payment: true, paymentRequest: true, bookingStage: { include: { booking: { include: { dealer: true } } } } },
      });
      const r = a.paymentRequest;
      if (!r) return;
      const sent = await tx.emailLog.findMany({ where: { paymentRequestId: r.id, template: { in: ['RECEIPT', 'PAYMENT_RECEIVED'] }, status: 'SENT' }, select: { template: true } });
      if (sent.some((s) => s.template === 'RECEIPT')) return;

      const b = a.bookingStage.booking;
      const vars = { stage: STAGE_LABEL[a.bookingStage.stage], amount: formatInr(toPaise(a.amountPaise)), invoice_number: a.invoice?.invoiceNumber ?? '' };
      const refs = { paymentRequestId: r.id, invoiceId: a.invoice?.id };
      if (a.invoice?.pdfPath) {
        const pdf = await readStored(a.invoice.pdfPath);
        await sendBookingEmail({
          bookingId: b.id,
          template: 'RECEIPT',
          vars,
          refs,
          attachments: [{ filename: `${a.invoice.invoiceNumber.replace(/\//g, '-')}.pdf`, content: pdf, contentType: 'application/pdf' }],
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

/** Retry for a FAILED or stuck invoice: queue whatever step is missing. */
export async function retryInvoice(invoiceId: string) {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'PENDING', lastError: null } });
    await enqueueJob(tx, inv.pdfPath ? 'SEND_RECEIPT' : 'SAVE_PDF', inv.pdfPath ? inv.allocationId : inv.id);
  });
}
