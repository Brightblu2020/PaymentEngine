import { SETTLEMENT_RULES_KEY, getSettlementRules, parseHolidayCsv } from '../services/settlementRules.js';
import { ACCOUNTING_RULES_KEY, getAccountingRules } from '../services/accountingRules.js';
import { zoho } from '../services/zoho/index.js';
import { env } from '../env.js';
import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { DEFAULT_TEMPLATES, IN_THREAD_SUBJECT, loadTemplates, PLACEHOLDERS, TEMPLATE_KEYS, TEMPLATE_LABELS, THREAD_STARTERS, unknownPlaceholders } from '../services/email.js';
import { sendTestThread, SUBJECT_WARNING } from '../services/emailThread.js';
import { deriveFromGstin, getCompany, getGstRules } from '../services/company.js';
import { getGstRate } from '../services/settings.js';
import { SETTINGS_KEYS } from '../services/permissions.js';
import { COMMISSIONING_CONFIG_KEY, CommissioningConfigSchema, getCommissioningConfig } from '../services/commissioning.js';
import { DEFAULTS, getSettings, saveSettings } from '../services/settingsStore.js';
import { ACCOUNT_EMAIL_SETTING, ACCOUNT_PLACEHOLDERS, APP_NAME, DEFAULT_ACCOUNT_TEMPLATES, loadAccountTemplates, unknownAccountPlaceholders } from '../services/accounts.js';


const Sac = z.string().trim().regex(/^\d{4,8}$/, 'SAC/HSN must be 4-8 digits');
const GstBody = z
  .object({
    gstRate: z.number().min(0).max(28),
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
export const Template = z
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
// Each settings route checks its own settings.* permission (Step 5i).

settingsRouter.get('/', requirePermission(...SETTINGS_KEYS), validate({ query: none }), async (_req, res) => {
  const [gstRate, other, history, templates, company, gstRules, commissioning, accounting, settlement, holidays] = await Promise.all([
    getGstRate(),
    getSettings(Object.keys(DEFAULTS)),
    prisma.settingsHistory.findMany({ orderBy: { changedAt: 'desc' }, take: 50, include: { changedBy: { select: { name: true } } } }),
    loadTemplates(),
    getCompany(),
    getGstRules(),
    getCommissioningConfig(),
    getAccountingRules(),
    getSettlementRules(),
    prisma.bankHoliday.findMany({ orderBy: { date: 'asc' }, where: { date: { gte: new Date(Date.now() - 400 * 86_400_000) } } }),
  ]);
  res.json({
    // Survey/Kit amounts and GST mode are per OEM (OEM settings → Pricing); only the GST rate is global.
    pricing: { gstRate },
    email: {
      from: env.ACCOUNTS_FROM,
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
    accounting,
    settlement,
    bankHolidays: holidays.map((h) => ({ date: h.date.toISOString().slice(0, 10), name: h.name })),
    history: history.map((h) => ({ id: h.id, key: h.key, oldValue: h.oldValue, newValue: h.newValue, changedAt: h.changedAt, changedBy: h.changedBy?.name ?? null })),
  });
});

/** GST rules. Apply to new requests and new invoices only. */
settingsRouter.put('/gst', requirePermission('settings.company'), validate({ body: GstBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof GstBody>;
  const changed = await prisma.$transaction((tx) =>
    saveSettings(
      tx,
      { gst_rate: b.gstRate, gst_sac: b.sac, gst_line_description: b.lineDescription, einvoicing_applicable: b.einvoicingApplicable },
      req.user!,
      req.ip,
      'gst',
    ),
  );
  res.json({ changed });
});

const NullableId = z.string().trim().min(1).max(40).nullable();
const StageFlags = z.object({ SURVEY: z.boolean(), INSTALLATION_KIT: z.boolean() }).partial().strict();
const AccountingBody = z
  .object({
    quoteValidityDays: z.number().int().min(1).max(365).nullable(),
    invoiceDateRule: z.literal('PAYMENT_DATE_IST'),
    postRazorpayFeesToZoho: z.boolean(),
    salesReturnOnRefund: z.record(z.string().uuid(), StageFlags),
    zohoTaxIntraId: NullableId,
    zohoTaxInterId: NullableId,
    zohoDepositAccountId: NullableId,
    zohoFeeExpenseAccountId: NullableId.default(null),
    zohoFeePaidThroughAccountId: NullableId.default(null),
  })
  .strict();

/** Accounting rules and the Zoho tax mapping (Step 6a). Tax IDs must be Zoho taxes of the right kind. */
settingsRouter.put('/accounting', requirePermission('settings.company'), validate({ body: AccountingBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof AccountingBody>;
  if (b.zohoTaxIntraId || b.zohoTaxInterId) {
    const taxes = await zoho().listTaxes();
    for (const [label, id] of [['CGST + SGST', b.zohoTaxIntraId], ['IGST', b.zohoTaxInterId]] as const) {
      if (id && !taxes.some((t) => t.id === id)) throw new HttpError(422, 'UNKNOWN_ZOHO_TAX', `${label}: Zoho tax ${id} was not found`);
    }
  }
  const oemIds = Object.keys(b.salesReturnOnRefund);
  if (oemIds.length && (await prisma.oem.count({ where: { id: { in: oemIds } } })) !== oemIds.length) throw new HttpError(422, 'INVALID_OEM', 'Unknown OEM in the sales return settings');
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { [ACCOUNTING_RULES_KEY]: b }, req.user!, req.ip, 'accounting'));
  res.json({ changed, accounting: await getAccountingRules() });
});

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24 h, IST)');
const SettlementBody = z.object({ day0CutoffTime: HHMM, sundayIsSkipDay: z.boolean(), settlementCreditTime: HHMM }).strict();
const HolidayBody = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string().trim().min(1).max(120) }).strict();
const HolidayParams = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict();
const HolidayCsvBody = z.object({ csv: z.string().min(1).max(200_000) }).strict();
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Settlement rules (Step 6e). Versioned and audited like every setting. */
settingsRouter.put('/settlements', requirePermission('settings.company'), validate({ body: SettlementBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof SettlementBody>;
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { [SETTLEMENT_RULES_KEY]: b }, req.user!, req.ip, 'settlements'));
  res.json({ changed, settlement: await getSettlementRules() });
});

/** Bank holidays: add or rename one. Audited. */
settingsRouter.post('/bank-holidays', requirePermission('settings.company'), validate({ body: HolidayBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof HolidayBody>;
  await prisma.$transaction(async (tx) => {
    const before = await tx.bankHoliday.findUnique({ where: { date: day(b.date) } });
    await tx.bankHoliday.upsert({ where: { date: day(b.date) }, create: { date: day(b.date), name: b.name, createdById: req.user!.id }, update: { name: b.name } });
    await tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'BANK_HOLIDAY_SAVED', entityType: 'bank_holiday', entityId: b.date, before: before ? { name: before.name } : undefined, after: { name: b.name }, ip: req.ip } });
  });
  res.status(201).json({ date: b.date, name: b.name });
});

settingsRouter.delete('/bank-holidays/:date', requirePermission('settings.company'), validate({ params: HolidayParams, query: none }), async (req, res) => {
  const { date } = HolidayParams.parse(req.params);
  await prisma.$transaction(async (tx) => {
    const before = await tx.bankHoliday.findUnique({ where: { date: day(date) } });
    if (!before) throw new HttpError(404, 'NOT_FOUND', 'No bank holiday on that date');
    await tx.bankHoliday.delete({ where: { date: day(date) } });
    await tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'BANK_HOLIDAY_DELETED', entityType: 'bank_holiday', entityId: date, before: { name: before.name }, ip: req.ip } });
  });
  res.json({ ok: true });
});

/** Upload the year's holidays as CSV (date,name). Valid rows are saved (existing dates renamed); bad rows are listed. */
settingsRouter.post('/bank-holidays/upload', requirePermission('settings.company'), validate({ body: HolidayCsvBody, query: none }), async (req, res) => {
  const { rows, errors } = parseHolidayCsv((req.body as z.infer<typeof HolidayCsvBody>).csv);
  if (rows.length === 0) throw new HttpError(422, 'NO_VALID_ROWS', 'No valid rows in the file', { errors });
  const added = await prisma.$transaction(async (tx) => {
    let n = 0;
    for (const r of rows) {
      const existed = await tx.bankHoliday.findUnique({ where: { date: day(r.date) }, select: { date: true } });
      await tx.bankHoliday.upsert({ where: { date: day(r.date) }, create: { date: day(r.date), name: r.name, createdById: req.user!.id }, update: { name: r.name } });
      if (!existed) n++;
    }
    await tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'BANK_HOLIDAYS_UPLOADED', entityType: 'bank_holiday', entityId: 'upload', after: { rows: rows.length, added: n, rejected: errors.length, dates: rows.map((r) => r.date) }, ip: req.ip } });
    return n;
  });
  res.json({ saved: rows.length, added, updated: rows.length - added, errors });
});

/** Company details. PAN and state are derived from the GSTIN (read-only on screen). */
settingsRouter.put('/company', requirePermission('settings.company'), validate({ body: CompanyBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CompanyBody>;
  const d = deriveFromGstin(b.gstin)!;
  const company = { ...b, pan: d.pan, stateCode: d.stateCode, stateName: d.stateName };
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { company }, req.user!, req.ip, 'company'));
  res.json({ changed, company });
});

/** Default templates (copied into each new OEM; never used to send). Unknown placeholders are rejected. */
settingsRouter.put('/email', requirePermission('settings.email_templates'), validate({ body: EmailBody, query: none }), async (req, res) => {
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
settingsRouter.put('/commissioning-config', requirePermission('settings.system'), validate({ body: CommissioningConfigSchema, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CommissioningConfigSchema>;
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { [COMMISSIONING_CONFIG_KEY]: b }, req.user!, req.ip, 'commissioning_config'));
  res.json({ changed });
});

/** Stored only. Reads stay on PostgreSQL until Step 6. */
settingsRouter.put('/read-source', requirePermission('settings.system'), validate({ body: ReadSourceBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof ReadSourceBody>;
  if (b.readSource !== 'POSTGRES') throw new HttpError(409, 'NOT_AVAILABLE', 'Available after Firebase backup is set up (Step 6)');
  const changed = await prisma.$transaction((tx) => saveSettings(tx, { read_source: b.readSource }, req.user!, req.ip, 'read_source'));
  res.json({ changed });
});

/** Test email of a DEFAULT template (to Mailpit in dev) as a 2-email thread demo. */
settingsRouter.post('/email/test', requirePermission('settings.email_templates'), validate({ body: TestEmailBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof TestEmailBody>;
  res.json(await sendTestThread({ templates: await loadTemplates(), template: b.template, to: b.to ?? req.user!.email, gstRate: await getGstRate() }));
});

/* ---------- Step 7a: account emails (invite, reset password, password changed). Global, not per OEM. ---------- */

const AccountTemplate = z.object({ subject: z.string().trim().min(1, 'Required').max(150), body: z.string().trim().min(1, 'Required').max(5000) }).strict();
const AccountEmailsBody = z.object({ INVITE: AccountTemplate, RESET: AccountTemplate, PASSWORD_CHANGED: AccountTemplate }).strict();

settingsRouter.get('/account-emails', requirePermission('settings.email_templates'), validate({ query: none }), async (_req, res) => {
  const { templates } = await loadAccountTemplates();
  res.json({ templates, defaults: DEFAULT_ACCOUNT_TEMPLATES, placeholders: ACCOUNT_PLACEHOLDERS, appName: APP_NAME });
});

/** Saved as one versioned setting (settings_history + audit). The link placeholder must stay in invite and reset. */
settingsRouter.put('/account-emails', requirePermission('settings.email_templates'), validate({ body: AccountEmailsBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof AccountEmailsBody>;
  const bad: Record<string, string[]> = {};
  for (const [k, t] of Object.entries(b)) {
    const unknown = unknownAccountPlaceholders(`${t.subject} ${t.body}`);
    if (unknown.length) bad[k] = [`Unknown placeholders: ${unknown.map((u) => `{${u}}`).join(', ')}`];
    else if (k !== 'PASSWORD_CHANGED' && !t.body.includes('{link}')) bad[k] = ['The body must contain {link}'];
  }
  if (Object.keys(bad).length) throw new HttpError(422, 'INVALID_TEMPLATE', 'Fix the account email templates', bad);
  await prisma.$transaction((tx) => saveSettings(tx, { [ACCOUNT_EMAIL_SETTING]: b }, req.user!, req.ip, 'account_email_templates'));
  res.json({ templates: (await loadAccountTemplates()).templates });
});
