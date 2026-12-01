import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { DEFAULT_TEMPLATES, fill, formatInr, IN_THREAD_SUBJECT, loadTemplates, PLACEHOLDERS, renderEmail, sendEmail, TEMPLATE_LABELS, THREAD_STARTERS, unknownPlaceholders, type TemplateKey, type Vars } from '../services/email.js';
import { istDate, resolveSubject, SUBJECT_WARNING } from '../services/emailThread.js';
import { gstBreakdown } from '../services/gst.js';
import { financialYear, validateInvoiceFormat } from '../services/invoiceNumber.js';
import { deriveFromGstin, getCompany, getGstRules } from '../services/company.js';
import { getPricing } from '../services/settings.js';
import { COMMISSIONING_CONFIG_KEY, CommissioningConfigSchema, getCommissioningConfig } from '../services/commissioning.js';
import { DEFAULTS, getSettings, saveSettings } from '../services/settingsStore.js';

const ADMIN = requireRole('ADMIN');
const TEMPLATE_KEYS = Object.keys(DEFAULT_TEMPLATES) as [TemplateKey, ...TemplateKey[]];

const PricingBody = z
  .object({
    surveyAmountPaise: z.number().int().min(100).max(100_000_000),
    kitAmountPaise: z.number().int().min(100).max(100_000_000),
    // GST rate/mode moved to PUT /settings/gst; still accepted here for older clients.
    gstRate: z.number().min(0).max(28).optional(),
    gstMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']).optional(),
  })
  .strict();
const Sac = z.string().trim().regex(/^\d{4,8}$/, 'SAC/HSN must be 4-8 digits');
const GstBody = z
  .object({
    gstRate: z.number().min(0).max(28),
    gstMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']),
    sac: z.object({ SURVEY: Sac, INSTALLATION_KIT: Sac }).strict(),
    lineDescription: z.object({ SURVEY: z.string().trim().min(3).max(200), INSTALLATION_KIT: z.string().trim().min(3).max(200) }).strict(),
    einvoicingApplicable: z.boolean(),
  })
  .strict();
const CompanyBody = z
  .object({
    legalName: z.string().trim().min(2).max(200),
    tradeName: z.string().trim().max(200).default(''),
    gstin: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => !!deriveFromGstin(v), 'Enter a valid 15-character GSTIN with a valid state code'),
    address: z.string().trim().min(3).max(500),
    city: z.string().trim().min(2).max(80),
    pincode: z.string().trim().regex(/^[1-9]\d{5}$/, 'Pincode must be 6 digits'),
    email: z.string().trim().email().max(254),
    phone: z.string().trim().min(6).max(20),
  })
  .strict();
const InvoiceFormatBody = z.object({ format: z.string().trim().min(1).max(60), brand: z.string().trim().min(1).max(6), client: z.string().trim().min(1).max(6) }).strict();
const Template = z
  .object({
    subject: z.string().trim().min(1, 'Subject is required').max(150, 'Subject: max 150 characters'),
    body: z.string().trim().min(1, 'Body is required').max(4000),
    keepInThread: z.boolean().default(true),
  })
  .strict();
const EmailBody = z
  .object({
    supportContact: z.string().trim().min(3).max(200),
    refundInitiatedEnabled: z.boolean().default(false),
    templates: z.record(z.enum(TEMPLATE_KEYS), Template),
  })
  .strict();
const ReadSourceBody = z.object({ readSource: z.enum(['POSTGRES', 'FIREBASE']) }).strict();
const TestEmailBody = z.object({ template: z.enum(TEMPLATE_KEYS), to: z.string().email().optional() }).strict();

export const settingsRouter = Router();
settingsRouter.use(ADMIN); // the whole Settings area is Admin-only

settingsRouter.get('/', validate({ query: none }), async (_req, res) => {
  const [pricing, other, history, templates, company, gstRules, commissioning] = await Promise.all([
    getPricing(),
    getSettings(Object.keys(DEFAULTS)),
    prisma.settingsHistory.findMany({ orderBy: { changedAt: 'desc' }, take: 50, include: { changedBy: { select: { name: true } } } }),
    loadTemplates(),
    getCompany(),
    getGstRules(),
    getCommissioningConfig(),
  ]);
  const format = String(other.invoice_number_format);
  res.json({
    pricing,
    preview: { survey: gstBreakdown(pricing.surveyAmountPaise, pricing.gstRate, pricing.gstMode), kit: gstBreakdown(pricing.kitAmountPaise, pricing.gstRate, pricing.gstMode) },
    invoiceFormat: {
      format,
      brand: other.invoice_brand,
      client: other.invoice_client,
      version: other.invoice_format_version,
      currentFy: financialYear(new Date()),
      check: validateInvoiceFormat(format, String(other.invoice_brand), String(other.invoice_client)),
    },
    email: {
      from: process.env.NOREPLY_FROM ?? '',
      supportContact: templates.supportContact,
      refundInitiatedEnabled: templates.refundInitiatedEnabled,
      templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, templates[k]])),
      defaults: DEFAULT_TEMPLATES,
      labels: TEMPLATE_LABELS,
      starters: THREAD_STARTERS,
      inThreadSubject: IN_THREAD_SUBJECT,
      subjectWarning: SUBJECT_WARNING,
      placeholders: PLACEHOLDERS,
    },
    readSource: { value: other.read_source, available: false, note: 'Available after Firebase backup is set up (Step 6)' },
    company: { ...company, complete: !!deriveFromGstin(company.gstin) && !!company.legalName },
    gstRules,
    commissioning,
    history: history.map((h) => ({ id: h.id, key: h.key, oldValue: h.oldValue, newValue: h.newValue, changedAt: h.changedAt, changedBy: h.changedBy?.name ?? null })),
  });
});

/** Changes apply to new payment requests and new bookings only; existing ones keep their snapshot. */
settingsRouter.put('/pricing', validate({ body: PricingBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof PricingBody>;
  const changed = await prisma.$transaction((tx) =>
    saveSettings(
      tx,
      { survey_amount_paise: b.surveyAmountPaise, kit_amount_paise: b.kitAmountPaise, ...(b.gstRate != null ? { gst_rate: b.gstRate } : {}), ...(b.gstMode ? { gst_mode: b.gstMode } : {}) },
      req.user!,
      req.ip,
      'pricing',
    ),
  );
  res.json({ changed });
});

/** GST rules. Apply to new requests and new invoices only. */
settingsRouter.put('/gst', validate({ body: GstBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof GstBody>;
  const changed = await prisma.$transaction((tx) =>
    saveSettings(
      tx,
      { gst_rate: b.gstRate, gst_mode: b.gstMode, gst_sac: b.sac, gst_line_description: b.lineDescription, einvoicing_applicable: b.einvoicingApplicable },
      req.user!,
      req.ip,
      'gst',
    ),
  );
  res.json({ changed });
});

/** Company details. PAN and state are derived from the GSTIN (read-only on screen). */
settingsRouter.put('/company', validate({ body: CompanyBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CompanyBody>;
  const d = deriveFromGstin(b.gstin)!;
  const company = { ...b, pan: d.pan, stateCode: d.stateCode, stateName: d.stateName };
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { company }, req.user!, req.ip, 'company'));
  res.json({ changed, company });
});

/** New format applies to new invoices only (format_version is stored on each invoice). The FY sequence never resets. */
settingsRouter.put('/invoice-format', validate({ body: InvoiceFormatBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof InvoiceFormatBody>;
  const check = validateInvoiceFormat(b.format, b.brand, b.client);
  if (!check.ok) throw new HttpError(422, 'INVALID_FORMAT', check.errors.join('; '), { errors: check.errors, example: check.example });
  const changed = await prisma.$transaction(async (tx) => {
    const cur = await getSettings(['invoice_number_format', 'invoice_brand', 'invoice_client', 'invoice_format_version'], tx);
    const same = cur.invoice_number_format === b.format && cur.invoice_brand === b.brand && cur.invoice_client === b.client;
    if (same) return [];
    return saveSettings(
      tx,
      { invoice_number_format: b.format, invoice_brand: b.brand, invoice_client: b.client, invoice_format_version: (Number(cur.invoice_format_version) || 1) + 1 },
      req.user!,
      req.ip,
      'invoice_format',
    );
  });
  res.json({ changed, example: check.example });
});

/** Subjects and bodies of every dealer email. Unknown placeholders are rejected. */
settingsRouter.put('/email', validate({ body: EmailBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof EmailBody>;
  const problems: Record<string, string[]> = {};
  for (const [k, tpl] of Object.entries(b.templates)) {
    const bad = unknownPlaceholders(`${tpl.subject} ${tpl.body}`);
    if (bad.length) problems[k] = bad.map((p) => `{${p}}`);
  }
  if (Object.keys(problems).length) throw new HttpError(422, 'UNKNOWN_PLACEHOLDER', 'Unknown placeholders in a template', { problems });
  const changed = await prisma.$transaction((tx) =>
    saveSettings(
      tx,
      { email_support_contact: b.supportContact, email_refund_initiated_enabled: b.refundInitiatedEnabled, email_templates: b.templates as Prisma.InputJsonValue },
      req.user!,
      req.ip,
      'email',
    ),
  );
  res.json({ changed });
});

/** Mobile commissioning app config (served at GET /api/v1/mobile/commissioning/config). */
settingsRouter.put('/commissioning-config', validate({ body: CommissioningConfigSchema, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CommissioningConfigSchema>;
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { [COMMISSIONING_CONFIG_KEY]: b }, req.user!, req.ip, 'commissioning_config'));
  res.json({ changed });
});

/** Stored only. Reads stay on PostgreSQL until Step 6. */
settingsRouter.put('/read-source', validate({ body: ReadSourceBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof ReadSourceBody>;
  if (b.readSource !== 'POSTGRES') throw new HttpError(409, 'NOT_AVAILABLE', 'Available after Firebase backup is set up (Step 6)');
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { read_source: b.readSource }, req.user!, req.ip, 'read_source'));
  res.json({ changed });
});

const SAMPLE_BLOCK = { bookingId: 'HND-TEST-0001', customerName: 'Test Customer', carModel: 'Sample EV', stageLabel: 'Site Survey' };

/**
 * Test email (to Mailpit in dev) as a 2-email thread demo: a sample payment request starts the
 * thread, then the chosen template is sent as a reply with the saved subject rules.
 */
settingsRouter.post('/email/test', validate({ body: TestEmailBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof TestEmailBody>;
  const t = await loadTemplates();
  const p = await getPricing();
  const g = gstBreakdown(p.surveyAmountPaise, p.gstRate, p.gstMode);
  const to = b.to ?? req.user!.email;
  const vars: Vars = {
    booking_id: SAMPLE_BLOCK.bookingId,
    dealer_name: 'Sample Dealer',
    oem_name: 'Sample OEM',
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
    support_contact: t.supportContact,
    company_name: (await getCompany()).tradeName || 'BrightBlu',
    date: istDate(),
  };
  const block = { ...SAMPLE_BLOCK, channel: 'RAZORPAY_LINK' as const, totalPaise: g.totalPaise, taxablePaise: g.taxablePaise, gstPaise: g.gstPaise, gstRate: g.ratePercent, shortUrl: 'https://rzp.io/i/sample' };

  // 1) thread starter
  const first = resolveSubject(t, 'PAYMENT_REQUEST_LINK', vars, null);
  const r1 = renderEmail(fill(t.PAYMENT_REQUEST_LINK.body, vars), { dealerName: 'Sample Dealer', supportContact: t.supportContact, block });
  const rootId = await sendEmail({ to: [to], subject: `[TEST] ${first.subject}`, html: r1.html, text: r1.text, template: 'TEST' });
  // 2) the chosen template as a reply in that thread
  const isStarter = THREAD_STARTERS.includes(b.template);
  const second = resolveSubject(t, b.template, vars, `[TEST] ${first.threadSubject}`);
  const r2 = renderEmail(fill(t[b.template].body, { ...vars, thread_subject: second.threadSubject }), { dealerName: 'Sample Dealer', supportContact: t.supportContact, block: isStarter ? block : undefined });
  await sendEmail({ to: [to], subject: second.subject, html: r2.html, text: r2.text, template: 'TEST', inReplyTo: rootId, references: [rootId], warning: second.warning });
  res.json({ ok: true, to, emails: 2, warning: second.warning });
});
