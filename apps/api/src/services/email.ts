import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';

/* ---------- sending ---------- */

export type TemplateKey =
  | 'PAYMENT_REQUEST_LINK'
  | 'PAYMENT_REQUEST_QR'
  | 'QR_REISSUED'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CANCELLED'
  | 'PAYMENT_RECEIVED'
  | 'RECEIPT'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED';
/** What email_logs.template records (the template, or a variant such as a reminder). */
export type EmailKind = TemplateKey | 'PAYMENT_REMINDER' | 'TEST';

export type OutgoingEmail = {
  to: string[];
  subject: string;
  html: string;
  text: string;
  template: EmailKind;
  /** Message-ID this email replies to (the thread's last message). */
  inReplyTo?: string | null;
  /** Thread chain, root first. */
  references?: string[];
  attachments?: { filename: string; content: Buffer; contentType: string; cid?: string }[];
  refs?: { bookingId?: string; paymentRequestId?: string; invoiceId?: string };
  /** Saved on the email_logs row (e.g. the subject leaves the thread). */
  warning?: string | null;
};

/** Swappable sender. SMTP to Mailpit in dev, any SMTP relay in production. Returns the transport's info. */
export interface EmailSender {
  send(mail: OutgoingEmail & { messageId: string }): Promise<unknown>;
}

export class NodemailerSender implements EmailSender {
  private transport: Transporter;
  constructor() {
    this.transport =
      env.EMAIL_TRANSPORT === 'json'
        ? nodemailer.createTransport({ jsonTransport: true })
        : nodemailer.createTransport({
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            secure: env.SMTP_SECURE === 'true',
            auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
          });
  }
  async send(mail: OutgoingEmail & { messageId: string }) {
    return this.transport.sendMail({
      from: env.NOREPLY_FROM, // always the no-reply address, and no Reply-To on purpose
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      messageId: mail.messageId,
      inReplyTo: mail.inReplyTo ?? undefined,
      references: mail.references?.length ? mail.references : undefined,
      attachments: mail.attachments,
    });
  }
}

let sender: EmailSender = new NodemailerSender();
export const setEmailSender = (s: EmailSender) => {
  sender = s;
};
export const getEmailSender = () => sender;

const domain = () => env.NOREPLY_FROM.match(/@([^>\s]+)/)?.[1] ?? 'brightblu.local';
export const newMessageId = () => `<${randomUUID()}@${domain()}>`;

/** Sends one email and writes an email_logs row + audit entry either way. Returns the Message-ID. Throws on failure. */
export async function sendEmail(mail: OutgoingEmail): Promise<string> {
  if (mail.to.length === 0) throw new Error('No recipient email address');
  const messageId = newMessageId();
  const base = {
    to: mail.to,
    subject: mail.subject,
    template: mail.template,
    bookingId: mail.refs?.bookingId,
    paymentRequestId: mail.refs?.paymentRequestId,
    invoiceId: mail.refs?.invoiceId,
    messageId,
    inReplyTo: mail.inReplyTo ?? null,
    warning: mail.warning ?? null,
    attachments: (mail.attachments ?? []).map((a) => ({ filename: a.filename, contentType: a.contentType, bytes: a.content.length })),
  };
  try {
    await sender.send({ ...mail, messageId });
    const log = await prisma.emailLog.create({ data: { ...base, status: 'SENT', sentAt: new Date() } });
    await prisma.auditLog.create({
      data: { action: 'EMAIL_SENT', entityType: 'email', entityId: log.id, after: { template: mail.template, to: mail.to, subject: mail.subject, bookingId: mail.refs?.bookingId ?? null, warning: mail.warning ?? null } },
    });
    return messageId;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const log = await prisma.emailLog.create({ data: { ...base, status: 'FAILED', error } });
    await prisma.auditLog.create({ data: { action: 'EMAIL_FAILED', entityType: 'email', entityId: log.id, after: { template: mail.template, to: mail.to, error, bookingId: mail.refs?.bookingId ?? null } } });
    throw e;
  }
}

/* ---------- templates (Settings > Email) ---------- */

/** keepInThread: in-thread emails use "Re: <thread subject>" unless the Admin turns this off. */
export type Template = { subject: string; body: string; keepInThread: boolean };
export type Templates = Record<TemplateKey, Template> & { supportContact: string; refundInitiatedEnabled: boolean };

/** Templates that can start a booking's thread. Their subject is always used as written. */
export const THREAD_STARTERS: TemplateKey[] = ['PAYMENT_REQUEST_LINK', 'PAYMENT_REQUEST_QR'];
export const IN_THREAD_SUBJECT = 'Re: {thread_subject}';

export const PLACEHOLDERS = [
  'booking_id',
  'dealer_name',
  'customer_name',
  'stage',
  'amount',
  'gst_breakdown',
  'invoice_number',
  'payment_link',
  'refund_amount',
  'refund_id',
  'refund_type',
  'original_amount',
  'remaining_amount',
  'reason',
  'support_contact',
  'company_name',
  'date',
  'thread_subject',
] as const;
export type Vars = Partial<Record<(typeof PLACEHOLDERS)[number], string>>;

export const TEMPLATE_LABELS: Record<TemplateKey, string> = {
  PAYMENT_REQUEST_LINK: 'Payment request (link)',
  PAYMENT_REQUEST_QR: 'Payment request (QR)',
  QR_REISSUED: 'QR re-issued',
  PAYMENT_FAILED: 'Payment failed',
  PAYMENT_CANCELLED: 'Payment cancelled',
  PAYMENT_RECEIVED: 'Payment received (no invoice yet)',
  RECEIPT: 'Receipt with invoice',
  REFUND_INITIATED: 'Refund initiated (optional)',
  REFUND_PROCESSED: 'Refund processed',
};

const t = (subject: string, body: string): Template => ({ subject, body, keepInThread: true });
export const DEFAULT_TEMPLATES: Record<TemplateKey, Template> = {
  PAYMENT_REQUEST_LINK: t('Payment request – Booking {booking_id} – BrightBlu', 'Please pay the {stage} amount of {amount} ({gst_breakdown}) for booking {booking_id} using the secure Razorpay link below.'),
  PAYMENT_REQUEST_QR: t('Payment request – Booking {booking_id} – BrightBlu', 'Please pay the {stage} amount of {amount} ({gst_breakdown}) for booking {booking_id} by scanning the UPI QR code below. The QR is for this exact amount and can be used once.'),
  QR_REISSUED: t(IN_THREAD_SUBJECT, 'The earlier QR code for {stage} (booking {booking_id}) has expired. Please use this new QR code to pay {amount}.'),
  PAYMENT_FAILED: t(IN_THREAD_SUBJECT, 'A payment attempt of {amount} for {stage} (booking {booking_id}) failed: {reason}. Please retry with the same payment link or QR code.'),
  PAYMENT_CANCELLED: t(
    IN_THREAD_SUBJECT,
    'The {stage} payment request of {amount} for booking {booking_id} has been cancelled. This link/QR is no longer valid, please do not pay it. A new request will be sent if a payment is still needed.',
  ),
  PAYMENT_RECEIVED: t(IN_THREAD_SUBJECT, 'We have received {amount} for {stage} (booking {booking_id}) on {date}. The tax invoice will follow in this email thread.'),
  RECEIPT: t(IN_THREAD_SUBJECT, 'We have received {amount} for {stage} (booking {booking_id}). Tax invoice {invoice_number} is attached.'),
  REFUND_INITIATED: t(IN_THREAD_SUBJECT, 'A {refund_type} of {refund_amount} for {stage} (booking {booking_id}) has been approved and sent to Razorpay. We will confirm once it is processed.'),
  REFUND_PROCESSED: t(
    IN_THREAD_SUBJECT,
    'A {refund_type} of {refund_amount} for {stage} (booking {booking_id}) was processed on {date}. Original payment: {original_amount}. Remaining paid amount: {remaining_amount}. Razorpay refund ID: {refund_id}.\n\nThe amount usually reaches the original payment account in 5-7 working days.',
  ),
};

/** Old saved templates used {{camelCase}}; they are read as the new {snake_case} names. */
const LEGACY: Record<string, string> = {
  dealerName: 'dealer_name',
  bookingId: 'booking_id',
  customerName: 'customer_name',
  stage: 'stage',
  amount: 'amount',
  gst: 'gst_breakdown',
  taxable: 'gst_breakdown',
  invoiceNumber: 'invoice_number',
  reason: 'reason',
  supportContact: 'support_contact',
  vehicle: 'customer_name',
};
export const normalizeLegacy = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => `{${LEGACY[k] ?? k}}`);

/** Placeholders in `text` that are not known. */
export const unknownPlaceholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].filter((k) => !(PLACEHOLDERS as readonly string[]).includes(k));

export async function loadTemplates(): Promise<Templates> {
  const rows = await prisma.setting.findMany({ where: { key: { in: ['email_templates', 'email_support_contact', 'email_refund_initiated_enabled'] } } });
  const saved = (rows.find((r) => r.key === 'email_templates')?.value ?? {}) as Partial<Record<TemplateKey, Partial<Template>>>;
  const out = {
    supportContact: String(rows.find((r) => r.key === 'email_support_contact')?.value ?? 'support@brightblu.com'),
    refundInitiatedEnabled: rows.find((r) => r.key === 'email_refund_initiated_enabled')?.value === true,
  } as Templates;
  for (const k of Object.keys(DEFAULT_TEMPLATES) as TemplateKey[]) {
    const s = saved[k] ?? {};
    out[k] = {
      subject: normalizeLegacy(s.subject || DEFAULT_TEMPLATES[k].subject),
      body: normalizeLegacy(s.body || DEFAULT_TEMPLATES[k].body),
      keepInThread: s.keepInThread ?? true,
    };
  }
  return out;
}

/* ---------- rendering ---------- */

const inr = (paise: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(paise / 100)}`;
export const formatInr = inr;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Replaces {name} with the value. Unknown or missing placeholders become empty; "()" left behind is removed. */
export const fill = (text: string, vars: Vars) =>
  normalizeLegacy(text)
    .replace(/\{(\w+)\}/g, (_m, k: string) => (vars as Record<string, string | undefined>)[k] ?? '')
    .replace(/\s*\(\s*\)/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();

/** Request emails add the amount table and the Pay button / QR image under the template text. */
export type RequestBlock = {
  bookingId: string;
  customerName: string | null;
  carModel: string | null;
  stageLabel: string;
  channel: 'RAZORPAY_LINK' | 'RAZORPAY_QR';
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstRate: number;
  shortUrl?: string | null;
  qrCid?: string;
};

function amountTable(c: RequestBlock) {
  const row = (k: string, v: string) => `<tr><td style="padding:4px 0;color:#6b7280">${k}</td><td align="right" style="padding:4px 0">${v}</td></tr>`;
  return `<table width="100%" style="font-size:14px;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;margin:12px 0">
${row('Booking ID', esc(c.bookingId))}${c.customerName ? row('Customer', esc(c.customerName)) : ''}${c.carModel ? row('Vehicle', esc(c.carModel)) : ''}${row('Stage', esc(c.stageLabel))}
${row('Taxable value', inr(c.taxablePaise))}${row(`GST ${c.gstRate}%`, inr(c.gstPaise))}${row('<strong>Total payable</strong>', `<strong>${inr(c.totalPaise)}</strong>`)}</table>`;
}

function payBlock(c: RequestBlock) {
  if (c.channel === 'RAZORPAY_QR') {
    return `<p style="text-align:center;margin:16px 0"><img src="cid:${c.qrCid}" width="260" style="width:260px;max-width:100%;height:auto" alt="UPI QR code"/></p>
<p style="text-align:center;font-size:13px;color:#6b7280">Scan with any UPI app (BHIM, GPay, PhonePe, Paytm).</p>`;
  }
  return `<p style="text-align:center;margin:20px 0"><a href="${esc(c.shortUrl ?? '#')}" style="background:#2160e6;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Pay ${inr(c.totalPaise)}</a></p>
<p style="text-align:center;font-size:12px;color:#6b7280">${esc(c.shortUrl ?? '')}</p>`;
}

const para = (text: string) => text.split(/\n{2,}/).map((p) => `<p style="font-size:14px;line-height:20px">${esc(p).replace(/\n/g, '<br/>')}</p>`).join('');

/** Wraps template text in the BrightBlu email layout. `block` adds the amount table + pay button/QR. */
export function renderEmail(bodyText: string, opts: { dealerName: string; supportContact: string; block?: RequestBlock }) {
  const greeting = `Dear ${opts.dealerName} team,`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#0e1220">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#101a45;color:#ffffff;padding:16px 24px;font-weight:bold;letter-spacing:1px">BRIGHTBLU <span style="color:#01c1e3">HONDA EV</span></td></tr>
<tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:18px">${esc(greeting)}</h2>${para(bodyText)}${opts.block ? amountTable(opts.block) + payBlock(opts.block) : ''}</td></tr>
<tr><td style="padding:12px 24px;background:#f4f6fb;color:#6b7280;font-size:12px">This is an automated message from a no-reply address. Please do not reply. Questions: ${esc(opts.supportContact)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${greeting}\n\n${bodyText}${opts.block ? `\n\nTotal payable: ${inr(opts.block.totalPaise)}\n${opts.block.channel === 'RAZORPAY_LINK' ? `Pay here: ${opts.block.shortUrl ?? ''}` : 'Scan the attached UPI QR code to pay.'}` : ''}`;
  return { html, text };
}
