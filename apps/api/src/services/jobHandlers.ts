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
import { zoho } from './zoho/index.js';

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

/** Refund emails (PROCESSED always; INITIATED only when enabled in Settings). FAILED/REJECTED send nothing. */
async function sendRefundEmail(refundId: string, template: 'REFUND_PROCESSED' | 'REFUND_INITIATED') {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { allocation: { include: { bookingStage: true } } } });
  if (template === 'REFUND_PROCESSED' && r.status !== 'PROCESSED') return;
  // Amounts and thread are those of the refunded request (allocation). A refund of never-allocated
  // bulk-payment excess has no booking thread: no dealer email.
  const alloc = r.allocation;
  if (!alloc) return;
  // One email per refund and template: the refund ID is recorded in the audit trail of the email.
  const dup = await prisma.auditLog.findFirst({ where: { action: 'REFUND_EMAIL_SENT', entityId: r.id, after: { path: ['template'], equals: template } } });
  if (dup) return;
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
    refs: { paymentRequestId: alloc.paymentRequestId ?? undefined },
  });
  // Marker for "sent once"; kept out of the booking timeline (which already shows the email).
  await prisma.auditLog.create({ data: { action: 'REFUND_EMAIL_SENT', entityType: 'refund_email', entityId: r.id, after: { template, messageId } } });
}

/** Credit note for a processed refund (Zoho adapter; mock does nothing). */
async function createCreditNote(refundId: string) {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const inv = r.allocationId ? await invoiceOfAllocation(r.allocationId) : null;
  if (!inv) return;
  const { zohoCreditNoteId } = await zoho().createCreditNote({ invoiceNumber: invoiceLabel(inv), zohoInvoiceId: inv.zohoId, amountPaise: toPaise(r.amountPaise), reason: r.reason });
  if (zohoCreditNoteId) await prisma.auditLog.create({ data: { action: 'CREDIT_NOTE_CREATED', entityType: 'refund', entityId: refundId, after: { zohoCreditNoteId } } });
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
  registerJobHandler('CREATE_CREDIT_NOTE', createCreditNote);
  registerJobHandler('SEND_CANCEL_NOTICE', sendCancelNotice);
  registerJobHandler('SEND_REFUND_PROCESSED', (id) => sendRefundEmail(id, 'REFUND_PROCESSED'));
  registerJobHandler('SEND_REFUND_INITIATED', (id) => sendRefundEmail(id, 'REFUND_INITIATED'));
  registerJobHandler('COMMISSIONING_REPORT', generateCommissioningReport, failCommissioningReport);
  registerJobHandler('SYNC_DEALER_ZOHO', syncDealerJob);
  registerJobHandler('CREATE_QUOTE_AND_LINK', quoteAndLinkJob);
  registerJobHandler('DECLINE_QUOTE', declineQuote);
}
