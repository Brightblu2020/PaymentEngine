import type { Prisma, StageType } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { financialYear, istDate } from '../lib/fy.js';
import { toPaise } from '../lib/money.js';
import { getAccountingRules, type AccountingRules } from './accountingRules.js';
import { invoiceSkuText } from './charger-sku.mapper.js';
import { companyStateCode, dealerStateCode } from './company.js';
import { ZOHO_PLACE_OF_SUPPLY } from './gstStates.js';
import { invoiceLineDescription } from './invoices.js';
import { enqueueJob } from './jobs.js';
import { STAGE_LABEL, sendRequestEmail, type Actor } from './paymentRequests.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';
import { saveFile } from './storage.js';
import { ZohoError, zoho, type ZohoDoc, type ZohoSalesDocInput } from './zoho/index.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** Statuses the quote-and-link job works on. SENT/PAID/CANCELLED mean there is nothing (left) to do. */
const WORKABLE = ['CREATED', 'FAILED_QUOTE', 'FAILED_LINK'] as const;
/** The queued job is a safety net (process crash); the API runs the same work inline right away. */
const JOB_GRACE_MS = 10 * 60 * 1000;

/** The quote of a request (zoho_documents, type QUOTE), if any. */
export const quoteOfRequest = (requestId: string, db: Pick<typeof prisma, 'zohoDocument'> = prisma) =>
  db.zohoDocument.findFirst({ where: { type: 'QUOTE', paymentRequestId: requestId }, orderBy: { createdAt: 'desc' } });

/**
 * What a quote for this stage needs from Settings: the OEM's Zoho item for the stage, the Zoho tax for the
 * dealer's state, and the dealer's Zoho contact. Returns the values, or the reason why it is not ready.
 */
export async function zohoSetupFor(
  db: Db,
  input: { oemId: string; stage: StageType; dealer: { name: string; gstin: string | null; state: string | null; zohoContactId: string | null } },
  rules?: AccountingRules,
): Promise<{ ok: true; itemId: string; taxId: string; placeOfSupply: string; customerId: string; rules: AccountingRules } | { ok: false; code: string; message: string }> {
  const r = rules ?? (await getAccountingRules());
  if (!input.dealer.zohoContactId) return { ok: false, code: 'DEALER_NOT_SYNCED', message: `Dealer not synced with Zoho: ${input.dealer.name} (OEM settings → Dealers → Sync with Zoho)` };
  const pricing = await db.oemPricing.findUnique({ where: { oemId: input.oemId }, select: { surveyZohoItemId: true, kitZohoItemId: true } });
  const itemId = input.stage === 'SURVEY' ? pricing?.surveyZohoItemId : pricing?.kitZohoItemId;
  if (!itemId) return { ok: false, code: 'ZOHO_NOT_CONFIGURED', message: `No Zoho item for ${STAGE_LABEL[input.stage]} (OEM settings → Pricing)` };
  const dealerCode = dealerStateCode(input.dealer);
  const placeOfSupply = dealerCode ? ZOHO_PLACE_OF_SUPPLY[dealerCode] : undefined;
  if (!dealerCode || !placeOfSupply) return { ok: false, code: 'ZOHO_NOT_CONFIGURED', message: `The dealer's state is unknown (check the dealer's GSTIN)` };
  const sameState = dealerCode === (await companyStateCode(db));
  const taxId = sameState ? r.zohoTaxIntraId : r.zohoTaxInterId;
  if (!taxId) return { ok: false, code: 'ZOHO_NOT_CONFIGURED', message: `No Zoho ${sameState ? 'CGST + SGST' : 'IGST'} tax mapped (Company & GST → Accounting rules)` };
  return { ok: true, itemId, taxId, placeOfSupply, customerId: input.dealer.zohoContactId, rules: r };
}

type Setup = { itemId: string; taxId: string; placeOfSupply: string; customerId: string };

/**
 * The Zoho sales document (quote, or tax invoice from it) for one stage: one line with the stage's Zoho item,
 * rate = the amount for GST inclusive or the taxable value for exclusive, the Zoho tax for the dealer's state,
 * and notes with the OEM, OEM booking ID, stage and charger. The kit line names the charger SKU.
 */
export function salesDocFor(input: {
  stage: StageType;
  booking: { oemBookingId: string; oem: { name: string }; chargerSku: { modelName: string; skuCode: string } };
  setup: Setup;
  gstMode: 'INCLUSIVE' | 'EXCLUSIVE' | null;
  amountPaise: number;
  taxablePaise: number;
  referenceNumber: string;
  date: Date;
}): ZohoSalesDocInput {
  const { stage, booking, setup } = input;
  const inclusive = input.gstMode !== 'EXCLUSIVE';
  const sku = invoiceSkuText(booking.chargerSku);
  return {
    customerId: setup.customerId,
    date: input.date,
    referenceNumber: input.referenceNumber,
    placeOfSupply: setup.placeOfSupply,
    isInclusiveTax: inclusive,
    lines: [
      {
        itemId: setup.itemId,
        description: invoiceLineDescription(stage, `${booking.oem.name} ${STAGE_LABEL[stage]} - booking ${booking.oemBookingId}`, sku),
        quantity: 1,
        ratePaise: inclusive ? input.amountPaise : input.taxablePaise,
        taxId: setup.taxId,
      },
    ],
    notes: [`OEM: ${booking.oem.name}`, `OEM booking ID: ${booking.oemBookingId}`, `Stage: ${STAGE_LABEL[stage]}`, ...(stage === 'INSTALLATION_KIT' ? [`Charger: ${sku}`] : [])].join('\n'),
  };
}

/** Refuses a new request when Zoho is not set up for it (inside the request's transaction). */
export async function assertZohoReady(tx: Db, input: Parameters<typeof zohoSetupFor>[1]) {
  const s = await zohoSetupFor(tx, input);
  if (!s.ok) throw new HttpError(409, s.code, s.message);
}

/** Queue the safety-net job with the request (same transaction). */
export const enqueueQuoteAndLink = (tx: Prisma.TransactionClient, requestId: string) => enqueueJob(tx, 'CREATE_QUOTE_AND_LINK', requestId, new Date(Date.now() + JOB_GRACE_MS));

type Outcome = { status: 'SENT' | 'CREATED' | 'FAILED_QUOTE' | 'FAILED_LINK' | 'SKIPPED'; error: string | null };

async function fail(requestId: string, status: 'FAILED_QUOTE' | 'FAILED_LINK', error: string, actor: Actor, extra: Record<string, unknown> = {}) {
  await prisma.$transaction([
    prisma.paymentRequest.update({ where: { id: requestId }, data: { status, lastError: error.slice(0, 1000) } }),
    prisma.auditLog.create({
      data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: status === 'FAILED_QUOTE' ? 'QUOTE_FAILED' : 'PAYMENT_LINK_FAILED', entityType: 'payment_request', entityId: requestId, after: { error: error.slice(0, 1000), ...extra } as Prisma.InputJsonObject },
    }),
  ]);
}

const retryable = (e: unknown) => (e instanceof ZohoError ? e.retryable : true);

/**
 * Job CREATE_QUOTE_AND_LINK (ref = payment request id), also run inline by the API right after the request
 * is saved, and by Retry. Steps, each skipped when already done, so a retry never duplicates anything:
 *  1. Zoho quote (estimate) for the dealer's contact, looked up by reference first (reference = request public_id).
 *  2. Zoho's total must equal ours to the paisa; otherwise FAILED_QUOTE and no link is ever sent.
 *  3. Quote PDF saved under zoho/quote/<FY>/.
 *  4. Razorpay link (same amount, notes carry the quote number).
 *  5. One email in the booking's thread with the quote PDF and the link, then the quote is marked sent in Zoho.
 * A retryable failure (Zoho/Razorpay down) is saved on the request and thrown, so the job runner retries it.
 */
export async function createQuoteAndLink(requestId: string, actor: Actor = null, opts: { throwRetryable?: boolean } = {}): Promise<Outcome> {
  const throwRetryable = opts.throwRetryable ?? true;
  const r = await prisma.paymentRequest.findUnique({
    where: { id: requestId },
    include: { bookingStage: { include: { booking: { include: { dealer: true, oem: { select: { name: true } }, chargerSku: { select: { modelName: true, skuCode: true } } } } } } },
  });
  if (!r || !(WORKABLE as readonly string[]).includes(r.status)) return { status: 'SKIPPED', error: null };
  const stage = r.bookingStage.stage;
  const booking = r.bookingStage.booking;
  const amount = toPaise(r.amountPaise);

  // 1-3. Quote
  let quote = await quoteOfRequest(r.id);
  if (!quote || quote.status !== 'CREATED' || !quote.pdfPath) {
    const setup = await zohoSetupFor(prisma, { oemId: booking.oemId, stage, dealer: booking.dealer });
    if (!setup.ok) {
      await fail(r.id, 'FAILED_QUOTE', setup.message, actor, { code: setup.code });
      return { status: 'FAILED_QUOTE', error: setup.message };
    }
    try {
      let doc: ZohoDoc | null = quote?.zohoId ? await zoho().getEstimate(quote.zohoId) : await zoho().findEstimateByReference(r.publicId);
      if (!doc) {
        const days = setup.rules.quoteValidityDays;
        doc = await zoho().createEstimate({
          ...salesDocFor({ stage, booking, setup, gstMode: r.gstMode, amountPaise: amount, taxablePaise: toPaise(r.taxablePaise), referenceNumber: r.publicId, date: new Date() }),
          expiryDate: days ? new Date(Date.now() + days * 86_400_000) : null,
        });
      }
      quote = await saveQuoteDoc(r, booking, doc, quote?.id ?? null);
      // 2. Never send a link for an amount Zoho does not agree with.
      if (doc.totalPaise !== amount) {
        const msg = `Zoho quote ${doc.number} total ${doc.totalPaise} paise differs from the request ${amount} paise`;
        await prisma.zohoDocument.update({ where: { id: quote.id }, data: { status: 'FAILED', lastError: msg } });
        await fail(r.id, 'FAILED_QUOTE', msg, actor, { code: 'QUOTE_AMOUNT_MISMATCH', quoteNumber: doc.number, zohoTotalPaise: doc.totalPaise, requestPaise: amount });
        console.error(`[quote] ${msg} (request ${r.publicId})`);
        return { status: 'FAILED_QUOTE', error: msg };
      }
      if (!quote.pdfPath) {
        const pdf = await zoho().getEstimatePdf(doc.id);
        const { relPath, sha256 } = await saveFile(`zoho/quote/${financialYear(new Date())}/${(doc.number || r.publicId).replace(/[/\\ ]/g, '-')}.pdf`, pdf);
        quote = await prisma.zohoDocument.update({ where: { id: quote.id }, data: { pdfPath: relPath, sha256, status: 'CREATED', lastError: null } });
      } else if (quote.status !== 'CREATED') {
        quote = await prisma.zohoDocument.update({ where: { id: quote.id }, data: { status: 'CREATED', lastError: null } });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await fail(r.id, 'FAILED_QUOTE', msg, actor);
      if (retryable(e) && throwRetryable) throw e;
      return { status: 'FAILED_QUOTE', error: msg };
    }
  }

  // 4. Razorpay link (only once; a retry after a link failure retries just this step)
  let shortUrl = r.shortUrl;
  if (!r.razorpayLinkId) {
    try {
      const link = await razorpay().createPaymentLink({
        amountPaise: amount,
        referenceId: r.referenceId!,
        description: `${STAGE_LABEL[stage]} - ${booking.oemBookingId}`,
        customer: { name: booking.dealer.name, email: booking.dealer.emails[0] },
        notes: { booking_id: booking.publicId, oem_booking_id: booking.oemBookingId, stage, payment_request_id: r.id, quote_number: quote.zohoNumber ?? '' },
      });
      shortUrl = link.shortUrl;
      await prisma.paymentRequest.update({ where: { id: r.id }, data: { razorpayLinkId: link.id, shortUrl: link.shortUrl } });
    } catch (e) {
      const msg = `Razorpay: ${gatewayErrorMessage(e)}`;
      await fail(r.id, 'FAILED_LINK', msg, actor, { quoteNumber: quote.zohoNumber });
      if (throwRetryable) throw e;
      return { status: 'FAILED_LINK', error: msg };
    }
  }

  // Back to CREATED (quote and link ready) before the email; a failed email leaves it CREATED for Resend.
  await prisma.paymentRequest.update({ where: { id: r.id }, data: { status: 'CREATED', lastError: null, shortUrl } });

  // 5. Email with the quote PDF and the link, once.
  const fresh = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.id }, select: { status: true, emailMessageId: true } });
  if (fresh.status === 'CREATED' && !fresh.emailMessageId) {
    try {
      await sendRequestEmail(r.id, 'PAYMENT_REQUEST', actor);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (throwRetryable) throw e;
      return { status: 'CREATED', error: `Email could not be sent: ${msg}` };
    }
    try {
      if (quote.zohoId) await zoho().markEstimate(quote.zohoId, 'sent');
      await prisma.zohoDocument.update({ where: { id: quote.id }, data: { zohoStatus: 'sent' } });
    } catch (e) {
      // Not worth failing the request: the quote was emailed. Logged for the accounts team.
      console.error(`[quote] could not mark ${quote.zohoNumber} sent in Zoho: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { status: 'SENT', error: null };
}

type RequestRow = { id: string; publicId: string; bookingStageId: string; amountPaise: bigint; taxablePaise: bigint | null; gstPaise: bigint | null };
type BookingRow = { id: string; oemId: string; dealerId: string; dealer: { gstin: string | null; state: string | null } };

/** Inserts or refreshes the QUOTE row from Zoho's answer (amounts in paise; GST split from Zoho's tax total). */
async function saveQuoteDoc(r: RequestRow, booking: BookingRow, doc: ZohoDoc, existingId: string | null) {
  const same = dealerStateCode(booking.dealer) === (await companyStateCode());
  const tax = doc.taxTotalPaise;
  const split = same ? { cgstPaise: BigInt(Math.floor(tax / 2)), sgstPaise: BigInt(tax - Math.floor(tax / 2)), igstPaise: 0n } : { cgstPaise: 0n, sgstPaise: 0n, igstPaise: BigInt(tax) };
  const data = {
    zohoId: doc.id,
    zohoNumber: doc.number || null,
    zohoStatus: doc.status || null,
    documentDate: doc.date ? new Date(`${doc.date}T00:00:00Z`) : istDate(new Date()),
    amountPaise: BigInt(doc.totalPaise),
    taxablePaise: BigInt(doc.subTotalPaise),
    ...split,
    referenceNumber: r.publicId,
    rawResponse: doc.raw as Prisma.InputJsonValue,
  };
  if (existingId) return prisma.zohoDocument.update({ where: { id: existingId }, data });
  return prisma.$transaction(async (tx) => {
    const created = await tx.zohoDocument.create({
      data: { type: 'QUOTE', status: 'PENDING', oemId: booking.oemId, dealerId: booking.dealerId, bookingId: booking.id, bookingStageId: r.bookingStageId, paymentRequestId: r.id, ...data },
    });
    await tx.auditLog.create({ data: { action: 'QUOTE_CREATED', entityType: 'zoho_document', entityId: created.id, after: { requestId: r.id, quoteNumber: created.zohoNumber, zohoId: created.zohoId, totalPaise: doc.totalPaise } } });
    return created;
  });
}

/** Job handler: retryable failures throw so the runner backs off and retries. */
export async function quoteAndLinkJob(requestId: string) {
  await createQuoteAndLink(requestId, null, { throwRetryable: true });
}

/** Job DECLINE_QUOTE (ref = payment request id): marks the cancelled request's Zoho quote declined. Idempotent. */
export async function declineQuote(requestId: string) {
  const q = await quoteOfRequest(requestId);
  if (!q?.zohoId || q.zohoStatus === 'declined') return;
  await zoho().markEstimate(q.zohoId, 'declined');
  await prisma.$transaction([
    prisma.zohoDocument.update({ where: { id: q.id }, data: { zohoStatus: 'declined' } }),
    prisma.auditLog.create({ data: { action: 'QUOTE_DECLINED', entityType: 'zoho_document', entityId: q.id, before: { zohoStatus: q.zohoStatus }, after: { zohoStatus: 'declined', requestId, quoteNumber: q.zohoNumber } } }),
  ]);
}
