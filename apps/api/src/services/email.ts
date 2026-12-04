import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';

/* ---------- sending ---------- */

export type TemplateKey =
  | 'PAYMENT_REQUEST_LINK'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CANCELLED'
  | 'PAYMENT_RECEIVED'
  | 'RECEIPT'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED';
/** What email_logs.template records (the template, or a variant such as a reminder). */
/** Booking emails, plus the account emails of Step 7a (invite, reset, password changed), which are not in a thread. */
export type EmailKind = TemplateKey | 'PAYMENT_REMINDER' | 'TEST' | 'ACCOUNT_INVITE' | 'ACCOUNT_RESET' | 'ACCOUNT_PASSWORD_CHANGED';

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
  /** Sender display name (the OEM's, e.g. "Honda Home Charging – BrightBlu"). The address stays the global accounts address (ACCOUNTS_FROM). */
  fromName?: string | null;
  /** Account emails only: the sender address (AUTH_EMAIL_FROM); default the accounts address. */
  fromAddress?: string | null;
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
      // Always the accounts address; replies go back to it. Only the display name can change per OEM.
      from: mail.fromName ? { name: mail.fromName, address: mail.fromAddress || accountsAddress() } : env.ACCOUNTS_FROM,
      replyTo: mail.fromAddress || accountsAddress(),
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

export const accountsAddress = () => env.ACCOUNTS_FROM.match(/<([^>]+)>/)?.[1] ?? env.ACCOUNTS_FROM.trim();
const domain = () => env.ACCOUNTS_FROM.match(/@([^>\s]+)/)?.[1] ?? 'brightblu.local';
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
      data: { action: 'EMAIL_SENT', entityType: 'email', entityId: log.id, after: { template: mail.template, to: mail.to, subject: mail.subject, fromName: mail.fromName ?? null, bookingId: mail.refs?.bookingId ?? null, warning: mail.warning ?? null } },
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
export const THREAD_STARTERS: TemplateKey[] = ['PAYMENT_REQUEST_LINK'];
export const IN_THREAD_SUBJECT = 'Re: {thread_subject}';

export const PLACEHOLDERS = [
  'booking_id',
  'oem_name',
  'oem_booking_id',
  'dealer_name',
  'customer_name',
  'stage',
  'amount',
  'gst_breakdown',
  'invoice_number',
  'quote_number',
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
  PAYMENT_FAILED: 'Payment failed',
  PAYMENT_CANCELLED: 'Payment cancelled',
  PAYMENT_RECEIVED: 'Payment received (no invoice yet)',
  RECEIPT: 'Receipt with invoice',
  REFUND_INITIATED: 'Refund initiated (optional)',
  REFUND_PROCESSED: 'Refund processed',
};

const t = (subject: string, body: string): Template => ({ subject, body, keepInThread: true });
export const DEFAULT_TEMPLATES: Record<TemplateKey, Template> = {
  PAYMENT_REQUEST_LINK: t('Payment request – Booking {booking_id} – BRIGHTBLU', 'Please pay the {stage} amount of {amount} ({gst_breakdown}) for booking {booking_id} using the secure Razorpay link below.'),
  PAYMENT_FAILED: t(IN_THREAD_SUBJECT, 'A payment attempt of {amount} for {stage} (booking {booking_id}) failed: {reason}. Please retry with the same payment link.'),
  PAYMENT_CANCELLED: t(
    IN_THREAD_SUBJECT,
    'The {stage} payment request of {amount} for booking {booking_id} has been cancelled. This link is no longer valid, please do not pay it. A new request will be sent if a payment is still needed.',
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

/**
 * Global templates (Settings -> Email). Since Step 5h these are only the DEFAULT copies given to a new OEM;
 * emails are always sent with the booking's OEM templates (loadOemTemplates). The global support contact
 * and the "refund initiated" switch still apply to every OEM.
 */
export async function loadTemplates(): Promise<Templates> {
  const rows = await prisma.setting.findMany({ where: { key: { in: ['email_templates', 'email_support_contact', 'email_refund_initiated_enabled'] } } });
  const saved = (rows.find((r) => r.key === 'email_templates')?.value ?? {}) as Partial<Record<TemplateKey, Partial<Template>>>;
  const out = {
    supportContact: String(rows.find((r) => r.key === 'email_support_contact')?.value ?? 'support@brightblu.com'),
    refundInitiatedEnabled: rows.find((r) => r.key === 'email_refund_initiated_enabled')?.value === true,
  } as Templates;
  for (const k of TEMPLATE_KEYS) {
    const s = saved[k] ?? {};
    out[k] = {
      subject: normalizeLegacy(s.subject || DEFAULT_TEMPLATES[k].subject),
      body: normalizeLegacy(s.body || DEFAULT_TEMPLATES[k].body),
      keepInThread: s.keepInThread ?? true,
    };
  }
  return out;
}

export const TEMPLATE_KEYS = Object.keys(DEFAULT_TEMPLATES) as [TemplateKey, ...TemplateKey[]];

export type OemEmail = {
  templates: Templates;
  /** Version of each OEM template row (optimistic locking in the editor). */
  versions: Partial<Record<TemplateKey, number>>;
  senderName: string | null;
  showLogo: boolean;
  logoPath: string | null;
  /** The OEM's own support contact, or null when it uses the global one. */
  oemSupportContact: string | null;
};

/**
 * The OEM's email setup: its own templates (oem_email_templates), sender name, logo and support contact
 * (falls back to the global one). A key with no OEM row uses the built-in text; the OEM checklist makes
 * sure every key has a row before the OEM can be unlocked.
 */
export async function loadOemTemplates(oemId: string, db: Pick<typeof prisma, 'oem' | 'oemEmailTemplate' | 'setting'> = prisma): Promise<OemEmail> {
  const [global, oem, rows] = await Promise.all([
    loadTemplates(),
    db.oem.findUniqueOrThrow({ where: { id: oemId }, select: { supportContact: true, emailSenderName: true, emailShowLogo: true, logoPath: true } }),
    db.oemEmailTemplate.findMany({ where: { oemId } }),
  ]);
  const templates = { supportContact: oem.supportContact || global.supportContact, refundInitiatedEnabled: global.refundInitiatedEnabled } as Templates;
  const versions: OemEmail['versions'] = {};
  for (const k of TEMPLATE_KEYS) {
    const r = rows.find((x) => x.templateKey === k);
    templates[k] = r ? { subject: normalizeLegacy(r.subject), body: normalizeLegacy(r.body), keepInThread: r.keepInThread } : { ...DEFAULT_TEMPLATES[k] };
    if (r) versions[k] = r.version;
  }
  return { templates, versions, senderName: oem.emailSenderName, showLogo: oem.emailShowLogo, logoPath: oem.logoPath, oemSupportContact: oem.supportContact };
}

/** Rows that copy the current global default templates into a new OEM. */
export async function defaultTemplateRows(oemId: string, updatedById: string | null) {
  const t = await loadTemplates();
  return TEMPLATE_KEYS.map((k) => ({ oemId, templateKey: k, subject: t[k].subject, body: t[k].body, keepInThread: t[k].keepInThread, updatedById }));
}

/** Content id of the OEM logo attached inline to an email. */
export const LOGO_CID = 'oem-logo@brightblu';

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

/** Request emails add the amount table and the Pay button under the template text. */
export type RequestBlock = {
  bookingId: string;
  customerName: string | null;
  carModel: string | null;
  stageLabel: string;
  channel: 'RAZORPAY_LINK' | 'RAZORPAY_ORDER';
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstRate: number;
  shortUrl?: string | null;
};

function amountTable(c: RequestBlock) {
  const row = (k: string, v: string) => `<tr><td style="padding:4px 0;color:#6b7280">${k}</td><td align="right" style="padding:4px 0">${v}</td></tr>`;
  return `<table width="100%" style="font-size:14px;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;margin:12px 0">
${row('Booking ID', esc(c.bookingId))}${c.customerName ? row('Customer', esc(c.customerName)) : ''}${c.carModel ? row('Vehicle', esc(c.carModel)) : ''}${row('Stage', esc(c.stageLabel))}
${row('Taxable value', inr(c.taxablePaise))}${row(`GST ${c.gstRate}%`, inr(c.gstPaise))}${row('<strong>Total payable</strong>', `<strong>${inr(c.totalPaise)}</strong>`)}</table>`;
}

function payBlock(c: RequestBlock) {
  return `<p style="text-align:center;margin:20px 0"><a href="${esc(c.shortUrl ?? '#')}" style="background:#2160e6;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Pay ${inr(c.totalPaise)}</a></p>
<p style="text-align:center;font-size:12px;color:#6b7280">${esc(c.shortUrl ?? '')}</p>`;
}

const para = (text: string) => text.split(/\n{2,}/).map((p) => `<p style="font-size:14px;line-height:20px">${esc(p).replace(/\n/g, '<br/>')}</p>`).join('');

/** Wraps template text in the BrightBlu email layout. `block` adds the amount table + pay button. */
/** `brand` is the OEM name shown in the header (e.g. Honda); without it the header says EV CHARGING. */
/** `logoCid` shows the OEM logo (attached inline with that content id) in the header. */
export function renderEmail(bodyText: string, opts: { dealerName: string; supportContact: string; block?: RequestBlock; brand?: string; logoCid?: string }) {
  const greeting = `Dear ${opts.dealerName} team,`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#0e1220">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#101a45;color:#ffffff;padding:16px 24px;font-weight:bold;letter-spacing:1px">${opts.logoCid ? `<img src="cid:${esc(opts.logoCid)}" alt="${esc(opts.brand ?? '')}" height="28" style="vertical-align:middle;margin-right:12px;background:#ffffff;border-radius:4px;padding:2px"/>` : ''}BRIGHTBLU <span style="color:#01c1e3">${esc((opts.brand ? `${opts.brand} EV` : 'EV CHARGING').toUpperCase())}</span></td></tr>
<tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:18px">${esc(greeting)}</h2>${para(bodyText)}${opts.block ? amountTable(opts.block) + payBlock(opts.block) : ''}</td></tr>
<tr><td style="padding:12px 24px;background:#f4f6fb;color:#6b7280;font-size:12px">Sent by BRIGHTBLU Accounts. You can reply to this email. Support: ${esc(opts.supportContact)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${greeting}\n\n${bodyText}${opts.block ? `\n\nTotal payable: ${inr(opts.block.totalPaise)}\nPay here: ${opts.block.shortUrl ?? ''}` : ''}`;
  return { html, text };
}
