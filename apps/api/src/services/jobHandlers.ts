import { postSettlementFees } from './settlements.js';
import { declineQuote, quoteAndLinkJob } from './quotes.js';
import { syncDealerJob } from './dealerZoho.js';
import { prisma } from '../lib/db.js';
import { toPaise } from '../lib/money.js';
import { formatInr } from './email.js';
import { sendBookingEmail } from './emailThread.js';
import { failCommissioningReport, generateCommissioningReport } from './commissioningReport.js';
import { createTaxInvoice, invoiceLabel, invoiceOfAllocation, recordZohoPayment, saveInvoicePdf, sendReceipt } from './invoices.js';
import { registerJobHandler } from './jobs.js';
import { cancelAtGateway, sendCancelNotice, STAGE_LABEL } from './paymentRequests.js';
import { expireBatch } from './paymentBatches.js';
import { createCreditNote, createSalesReturn, recordCreditNoteRefund, refundDoc, saveCreditNotePdf } from './creditNotes.js';
import { REFUND_EMAIL_GRACE_MS } from './refunds.js';
import { readStored } from './storage.js';
import { autoKitRequest } from './partnerCases.js';

/** "Last attempt failed" notice, in the booking's email thread. */
async function sendFailedNotice(paymentId: string) {
  const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { paymentRequest: true, bookingStage: true } });
  const r = p.paymentRequest;
  if (!r || r.status !== 'SENT' || !p.bookingStage) return; // paid or cancelled meanwhile (or a bulk payment): no notice
  const already = await prisma.emailLog.findFirst({ where: { paymentRequestId: r.id, template: 'PAYMENT_FAILED', status: 'SENT', createdAt: { gte: p.createdAt } } });
  if (already) return;
  await sendBookingEmail({
    bookingId: p.bookingStage.bookingId,
    template: 'PAYMENT_FAILED',
    vars: { stage: STAGE_LABEL[p.bookingStage.stage], amount: formatInr(toPaise(p.amountPaise)), reason: p.errorReason ?? 'the bank declined the payment' },
    refs: { paymentRequestId: r.id },
  });
}

/**
 * Refund emails (PROCESSED always; INITIATED only when enabled in Settings). FAILED/REJECTED send nothing.
 * REFUND_PROCESSED carries the Zoho credit note PDF (Step 6d). 30-minute rule, like receipts: while the PDF is
 * not ready it waits (saving the PDF queues this job again); after 30 min it goes without the PDF, and the
 * PDF follows in a second reply once ready. A refund without a credit note (skipped, failed) goes at once.
 */
async function sendRefundEmail(refundId: string, template: 'REFUND_PROCESSED' | 'REFUND_INITIATED') {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { allocation: { include: { bookingStage: true } } } });
  if (template === 'REFUND_PROCESSED' && r.status !== 'PROCESSED') return;
  // Amounts and thread are those of the refunded request (allocation). A refund of never-allocated
  // bulk-payment excess has no booking thread: no dealer email.
  const alloc = r.allocation;
  if (!alloc) return;
  // One email per refund and template (plus, for PROCESSED, one follow-up with the credit note PDF).
  const sent = await prisma.auditLog.findMany({ where: { action: 'REFUND_EMAIL_SENT', entityId: r.id, after: { path: ['template'], equals: template } }, select: { after: true } });
  const sentWithPdf = sent.some((s) => (s.after as { withPdf?: boolean } | null)?.withPdf);
  let attachments: { filename: string; content: Buffer; contentType: string }[] | undefined;
  let creditNote: string | null = null;
  if (template === 'REFUND_PROCESSED') {
    const cn = await refundDoc(r.id, 'CREDIT_NOTE');
    const expected = !cn || cn.status === 'CREATED' || cn.status === 'PENDING';
    if (sentWithPdf || (sent.length && !cn?.pdfPath)) return;
    if (cn?.pdfPath) {
      creditNote = cn.zohoNumber;
      attachments = [{ filename: `${(cn.zohoNumber ?? cn.publicId).replace(/[/\\ ]/g, '-')}.pdf`, content: await readStored(cn.pdfPath), contentType: 'application/pdf' }];
    } else if (expected && Date.now() - (r.processedAt ?? r.updatedAt).getTime() < REFUND_EMAIL_GRACE_MS) {
      return; // wait for the credit note PDF
    }
  } else if (sent.length) return;
  const original = toPaise(alloc.amountPaise);
  const refundAmount = toPaise(r.amountPaise);
  const full = refundAmount >= original;
  const messageId = await sendBookingEmail({
    bookingId: alloc.bookingStage.bookingId,
    template,
    vars: {
      stage: STAGE_LABEL[alloc.bookingStage.stage],
      amount: formatInr(original),
      original_amount: formatInr(original),
      refund_amount: formatInr(refundAmount),
      refund_id: r.razorpayRefundId ?? '',
      refund_type: full ? 'full refund' : 'partial refund',
      remaining_amount: formatInr(Math.max(0, original - toPaise(alloc.amountRefundedPaise))),
    },
    prefix: sent.length && attachments ? `The credit note ${creditNote ?? ''} for this refund is attached.\n\n` : undefined,
    attachments,
    refs: { paymentRequestId: alloc.paymentRequestId ?? undefined },
  });
  // Marker for "sent once"; kept out of the booking timeline (which already shows the email).
  await prisma.auditLog.create({ data: { action: 'REFUND_EMAIL_SENT', entityType: 'refund_email', entityId: r.id, after: { template, messageId, withPdf: !!attachments, creditNote } } });
}

let registered = false;
export function registerAllJobHandlers() {
  if (registered) return;
  registered = true;
  // After payment, per allocation (Step 6c): tax invoice → Zoho payment entry → invoice PDF → receipt.
  // When a step gives up for good, the tax invoice shows why; reconciliation flags the payment without an invoice.
  const invoiceGaveUp = (step: string) => async (allocationRef: string, error: string) => {
    const inv = await invoiceOfAllocation(allocationRef);
    if (inv) await prisma.zohoDocument.update({ where: { id: inv.id }, data: { ...(inv.zohoId ? {} : { status: 'FAILED' as const }), lastError: `${step}: ${error}`.slice(0, 2000) } });
  };
  registerJobHandler('CREATE_TAX_INVOICE', createTaxInvoice, invoiceGaveUp('Tax invoice'));
  registerJobHandler('RECORD_ZOHO_PAYMENT', recordZohoPayment, invoiceGaveUp('Payment entry'));
  registerJobHandler('SAVE_INVOICE_PDF', saveInvoicePdf, async (invoiceId, error) => {
    await prisma.zohoDocument.update({ where: { id: invoiceId }, data: { lastError: `Invoice PDF: ${error}`.slice(0, 2000) } });
  });
  // Jobs queued before Step 6c under the old names.
  registerJobHandler('CREATE_INVOICE', createTaxInvoice, invoiceGaveUp('Tax invoice'));
  registerJobHandler('SAVE_PDF', saveInvoicePdf);
  registerJobHandler('SEND_RECEIPT', sendReceipt);
  registerJobHandler('SEND_FAILED_NOTICE', sendFailedNotice);
  registerJobHandler('CANCEL_GATEWAY_REQUEST', cancelAtGateway);
  registerJobHandler('EXPIRE_PAYMENT_BATCH', expireBatch);
  // Refund documents in Zoho (Step 6d); CREATE_CREDIT_NOTE also runs jobs queued before 6d.
  registerJobHandler('CREATE_SALES_RETURN', createSalesReturn);
  registerJobHandler('CREATE_CREDIT_NOTE', createCreditNote);
  registerJobHandler('SAVE_CREDIT_NOTE_PDF', saveCreditNotePdf);
  registerJobHandler('RECORD_CREDIT_NOTE_REFUND', recordCreditNoteRefund);
  registerJobHandler('POST_SETTLEMENT_FEES', postSettlementFees);
  registerJobHandler('SEND_CANCEL_NOTICE', sendCancelNotice);
  registerJobHandler('SEND_REFUND_PROCESSED', (id) => sendRefundEmail(id, 'REFUND_PROCESSED'));
  registerJobHandler('SEND_REFUND_INITIATED', (id) => sendRefundEmail(id, 'REFUND_INITIATED'));
  registerJobHandler('COMMISSIONING_REPORT', generateCommissioningReport, failCommissioningReport);
  registerJobHandler('SYNC_DEALER_ZOHO', syncDealerJob);
  registerJobHandler('CREATE_QUOTE_AND_LINK', quoteAndLinkJob);
  registerJobHandler('DECLINE_QUOTE', declineQuote);
  // Partner API: Kit request once the Survey is paid and the site is ready (OK). Refid = booking id.
  registerJobHandler('AUTO_KIT_REQUEST', async (bookingId) => {
    await autoKitRequest(bookingId, null);
  });
}
