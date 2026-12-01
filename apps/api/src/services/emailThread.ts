import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getCompany } from './company.js';
import { fill, formatInr, IN_THREAD_SUBJECT, loadOemTemplates, LOGO_CID, renderEmail, sendEmail, THREAD_STARTERS, type EmailKind, type OemEmail, type OutgoingEmail, type RequestBlock, type TemplateKey, type Templates, type Vars } from './email.js';
import { gstBreakdown } from './gst.js';
import { readStored } from './storage.js';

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

/** Shared placeholders. `t.supportContact` is already the OEM's contact when it has one (loadOemTemplates). */
async function baseVars(t: Templates): Promise<Vars> {
  const c = await getCompany();
  return { support_contact: t.supportContact, company_name: c.tradeName || c.legalName || 'BrightBlu', date: istDate() };
}

/** The OEM logo as an inline attachment, when the OEM shows it in emails. A missing file just drops the logo. */
async function logoAttachment(e: OemEmail): Promise<NonNullable<OutgoingEmail['attachments']>[number] | null> {
  if (!e.showLogo || !e.logoPath) return null;
  try {
    const content = await readStored(e.logoPath);
    const ext = e.logoPath.split('.').pop();
    return { filename: `logo.${ext}`, content, contentType: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg', cid: LOGO_CID };
  } catch (err) {
    console.warn(`[email] OEM logo not readable (${e.logoPath}): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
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
      const b = await tx.booking.findUnique({ where: { id: input.bookingId }, include: { dealer: true, oem: { select: { name: true } } } });
      if (!b) throw new HttpError(404, 'NOT_FOUND', `Booking ${input.bookingId} not found`);
      // Always the booking's OEM templates, sender name, logo and support contact.
      const oemEmail = await loadOemTemplates(b.oemId);
      const t = oemEmail.templates;
      const logo = await logoAttachment(oemEmail);
      const vars: Vars = { ...(await baseVars(t)), booking_id: b.oemBookingId, oem_booking_id: b.oemBookingId, oem_name: b.oem.name, dealer_name: b.dealer.name, customer_name: b.customerName ?? '', ...input.vars };
      const { subject, threadSubject, warning } = resolveSubject(t, input.template, vars, b.emailThreadSubject);
      if (warning) console.warn(`[email] ${b.oemBookingId} ${input.template}: ${warning}`);

      const body = (input.prefix ?? '') + fill(t[input.template].body, { ...vars, thread_subject: threadSubject }) + (input.suffix ?? '');
      const { html, text } = renderEmail(body, { dealerName: b.dealer.name, supportContact: vars.support_contact ?? t.supportContact, block: input.block, brand: b.oem.name, logoCid: logo ? LOGO_CID : undefined });
      const chain = (b.emailThreadReferences ?? '').split(/\s+/).filter(Boolean);

      const messageId = await sendEmail({
        to: b.dealer.emails,
        subject,
        html,
        text,
        template: input.kind ?? input.template,
        inReplyTo: b.emailThreadLastMessageId,
        references: b.emailThreadRootMessageId ? capReferences([b.emailThreadRootMessageId, ...chain, b.emailThreadLastMessageId ?? '']) : [],
        attachments: logo ? [logo, ...(input.attachments ?? [])] : input.attachments,
        refs: { bookingId: b.id, ...input.refs },
        warning,
        fromName: oemEmail.senderName,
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
  const b = await prisma.booking.findUnique({ where: { id: bookingId }, include: { dealer: true, oem: { select: { name: true } } } });
  if (!b) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');
  const t = (await loadOemTemplates(b.oemId)).templates;
  const all: Vars = { ...(await baseVars(t)), booking_id: b.oemBookingId, oem_booking_id: b.oemBookingId, oem_name: b.oem.name, dealer_name: b.dealer.name, ...vars };
  return { ...resolveSubject(t, template, all, b.emailThreadSubject), templates: t, vars: all };
}

const SAMPLE_BLOCK = { bookingId: 'HND-TEST-0001', customerName: 'Test Customer', carModel: 'Sample EV', stageLabel: 'Site Survey' };

/**
 * Test email (to Mailpit in dev) as a 2-email thread demo: a sample payment request starts the thread,
 * then the chosen template is sent as a reply with the saved subject rules. `oem` = test with that OEM's
 * templates, sender name and logo; without it the global default copies are used.
 */
export async function sendTestThread(input: { templates: Templates; template: TemplateKey; to: string; gstRate: number; oem?: { name: string; email: OemEmail } }) {
  const t = input.templates;
  const g = gstBreakdown(177000, input.gstRate, 'INCLUSIVE'); // sample amount
  const vars: Vars = {
    ...(await baseVars(t)),
    booking_id: SAMPLE_BLOCK.bookingId,
    dealer_name: 'Sample Dealer',
    oem_name: input.oem?.name ?? 'Sample OEM',
    oem_booking_id: SAMPLE_BLOCK.bookingId,
    customer_name: SAMPLE_BLOCK.customerName,
    stage: SAMPLE_BLOCK.stageLabel,
    amount: formatInr(g.totalPaise),
    gst_breakdown: `${formatInr(g.taxablePaise)} + ${formatInr(g.gstPaise)} GST at ${g.ratePercent}%`,
    invoice_number: 'BB/HD/26-27/0001',
    payment_link: 'https://rzp.io/i/sample',
    refund_amount: formatInr(g.totalPaise),
    refund_id: 'rfnd_SAMPLE123',
    refund_type: 'full refund',
    original_amount: formatInr(g.totalPaise),
    remaining_amount: formatInr(0),
    reason: 'Sample bank decline',
  };
  const block = { ...SAMPLE_BLOCK, channel: 'RAZORPAY_LINK' as const, totalPaise: g.totalPaise, taxablePaise: g.taxablePaise, gstPaise: g.gstPaise, gstRate: g.ratePercent, shortUrl: 'https://rzp.io/i/sample' };
  const logo = input.oem ? await logoAttachment(input.oem.email) : null;
  const look = { dealerName: 'Sample Dealer', supportContact: t.supportContact, brand: input.oem?.name, logoCid: logo ? LOGO_CID : undefined };
  const extra = { template: 'TEST' as const, fromName: input.oem?.email.senderName ?? null, attachments: logo ? [logo] : undefined };

  // 1) thread starter
  const first = resolveSubject(t, 'PAYMENT_REQUEST_LINK', vars, null);
  const r1 = renderEmail(fill(t.PAYMENT_REQUEST_LINK.body, vars), { ...look, block });
  const rootId = await sendEmail({ ...extra, to: [input.to], subject: `[TEST] ${first.subject}`, html: r1.html, text: r1.text });
  // 2) the chosen template as a reply in that thread
  const isStarter = THREAD_STARTERS.includes(input.template);
  const second = resolveSubject(t, input.template, vars, `[TEST] ${first.threadSubject}`);
  const r2 = renderEmail(fill(t[input.template].body, { ...vars, thread_subject: second.threadSubject }), { ...look, block: isStarter ? block : undefined });
  await sendEmail({ ...extra, to: [input.to], subject: second.subject, html: r2.html, text: r2.text, inReplyTo: rootId, references: [rootId], warning: second.warning });
  return { ok: true, to: input.to, emails: 2, warning: second.warning };
}
