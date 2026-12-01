import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getCompany } from './company.js';
import { fill, IN_THREAD_SUBJECT, loadTemplates, renderEmail, sendEmail, THREAD_STARTERS, type EmailKind, type OutgoingEmail, type RequestBlock, type TemplateKey, type Templates, type Vars } from './email.js';

const MAX_REFERENCES = 10;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Today's date in IST as "28 Nov 2026". */
export function istDate(at = new Date()) {
  const x = new Date(at.getTime() + 5.5 * 3600_000);
  return `${String(x.getUTCDate()).padStart(2, '0')} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
}

/** Root first, then the most recent IDs, at most MAX_REFERENCES in total. */
export function capReferences(ids: string[]): string[] {
  const unique = ids.filter((id, i) => id && ids.indexOf(id) === i);
  if (unique.length <= MAX_REFERENCES) return unique;
  return [unique[0]!, ...unique.slice(-(MAX_REFERENCES - 1))];
}

export const SUBJECT_WARNING = 'Subject differs from the thread subject; Gmail and Outlook may split this into a new conversation.';

/**
 * Subject rule:
 *  - first email of a booking -> the starter template's subject (fully editable), which becomes the thread subject;
 *  - later emails -> "Re: <thread subject>", unless the template has keepInThread off and a custom
 *    subject, which is sent as written with a warning on the email log.
 */
export function resolveSubject(t: Templates, template: TemplateKey, vars: Vars, threadSubject: string | null) {
  if (!threadSubject) {
    const starter = THREAD_STARTERS.includes(template) ? t[template] : t.PAYMENT_REQUEST_LINK;
    const subject = fill(starter.subject, vars);
    return { subject, threadSubject: subject, warning: null as string | null };
  }
  const tpl = t[template];
  const custom = tpl.subject.trim() !== IN_THREAD_SUBJECT && !THREAD_STARTERS.includes(template);
  if (!tpl.keepInThread && custom) {
    return { subject: fill(tpl.subject, { ...vars, thread_subject: threadSubject }), threadSubject, warning: SUBJECT_WARNING };
  }
  return { subject: `Re: ${threadSubject}`, threadSubject, warning: null };
}

/** Shared placeholders. The OEM's support contact overrides the global one when set. */
async function baseVars(t: Templates, oemSupportContact?: string | null): Promise<Vars> {
  const c = await getCompany();
  return { support_contact: oemSupportContact || t.supportContact, company_name: c.tradeName || c.legalName || 'BrightBlu', date: istDate() };
}

/**
 * Sends one dealer email for a booking, always in that booking's single thread
 * (Survey + Installation Kit + every follow-up). A per-booking advisory lock keeps two emails
 * sent at the same moment from both replying to the same "last" message.
 * Recipients are the dealer's CURRENT emails, even if they changed since the thread started.
 */
export async function sendBookingEmail(input: {
  bookingId: string;
  template: TemplateKey;
  /** What email_logs records; defaults to the template. */
  kind?: EmailKind;
  vars: Vars;
  /** Text placed before the template body (e.g. "Reminder: ..."). */
  prefix?: string;
  /** Text placed after the template body (e.g. a cancellation reason). */
  suffix?: string;
  block?: RequestBlock;
  attachments?: OutgoingEmail['attachments'];
  refs?: { paymentRequestId?: string; invoiceId?: string };
}): Promise<string> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`email-thread:${input.bookingId}`}))`;
      const b = await tx.booking.findUnique({ where: { id: input.bookingId }, include: { dealer: true, oem: { select: { name: true, supportContact: true } } } });
      if (!b) throw new HttpError(404, 'NOT_FOUND', `Booking ${input.bookingId} not found`);
      const t = await loadTemplates();
      const vars: Vars = { ...(await baseVars(t, b.oem.supportContact)), booking_id: b.oemBookingId, oem_booking_id: b.oemBookingId, oem_name: b.oem.name, dealer_name: b.dealer.name, customer_name: b.customerName ?? '', ...input.vars };
      const { subject, threadSubject, warning } = resolveSubject(t, input.template, vars, b.emailThreadSubject);
      if (warning) console.warn(`[email] ${b.oemBookingId} ${input.template}: ${warning}`);

      const body = (input.prefix ?? '') + fill(t[input.template].body, { ...vars, thread_subject: threadSubject }) + (input.suffix ?? '');
      const { html, text } = renderEmail(body, { dealerName: b.dealer.name, supportContact: vars.support_contact ?? t.supportContact, block: input.block, brand: b.oem.name });
      const chain = (b.emailThreadReferences ?? '').split(/\s+/).filter(Boolean);

      const messageId = await sendEmail({
        to: b.dealer.emails,
        subject,
        html,
        text,
        template: input.kind ?? input.template,
        inReplyTo: b.emailThreadLastMessageId,
        references: b.emailThreadRootMessageId ? capReferences([b.emailThreadRootMessageId, ...chain, b.emailThreadLastMessageId ?? '']) : [],
        attachments: input.attachments,
        refs: { bookingId: b.id, ...input.refs },
        warning,
      });

      const root = b.emailThreadRootMessageId ?? messageId;
      const refs = capReferences([root, ...chain, messageId]).join(' ');
      // Raw update so an email does not bump bookings.updated_at (the list's "last update").
      await tx.$executeRaw`
        UPDATE bookings SET email_thread_root_message_id = ${root}, email_thread_subject = ${threadSubject},
          email_thread_last_message_id = ${messageId}, email_thread_references = ${refs}
        WHERE id = ${b.id}::uuid`;
      return messageId;
    },
    { timeout: 60_000, maxWait: 30_000 },
  );
}

/** Subject the next email of this booking would get (used by the Send panel preview). */
export async function nextSubject(bookingId: string, template: TemplateKey, vars: Vars) {
  const b = await prisma.booking.findUnique({ where: { id: bookingId }, include: { dealer: true, oem: { select: { name: true, supportContact: true } } } });
  const t = await loadTemplates();
  const all: Vars = { ...(await baseVars(t, b?.oem.supportContact)), booking_id: b?.oemBookingId ?? '', oem_booking_id: b?.oemBookingId ?? '', oem_name: b?.oem.name ?? '', dealer_name: b?.dealer.name ?? '', ...vars };
  return { ...resolveSubject(t, template, all, b?.emailThreadSubject ?? null), templates: t, vars: all };
}
