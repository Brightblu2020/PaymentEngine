import { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { anySignedIn, requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { skuView } from '../services/chargerSkus.js';
import { defaultTemplateRows, loadOemTemplates, PLACEHOLDERS, TEMPLATE_KEYS, TEMPLATE_LABELS, THREAD_STARTERS, IN_THREAD_SUBJECT, unknownPlaceholders, type TemplateKey } from '../services/email.js';
import { sendTestThread, SUBJECT_WARNING } from '../services/emailThread.js';
import { financialYear, invoiceBrand, otherOemPatterns, renderInvoiceNumber, validateOemPattern } from '../services/invoiceNumber.js';
import { getGstRate } from '../services/settings.js';
import { DEFAULT_INVOICE_FORMAT } from '../services/settingsStore.js';
import { testPasswordHash, userView } from '../services/users.js';
import { Template } from './settings.js';
import { INVOICE_CLIENT_CODE_RE, oemChecklist, oemView, openRequestCount } from '../services/oems.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';
import { readStored, saveFile } from '../services/storage.js';

const IdParams = z.object({ id: z.string().uuid() }).strict();
const LinkParams = z.object({ id: z.string().uuid(), linkId: z.string().uuid() }).strict();
const ClientCode = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .refine((v) => INVOICE_CLIENT_CODE_RE.test(v), '2 to 4 upper-case letters (e.g. HY)');
const DealerCode = z
  .string()
  .trim()
  .min(1, 'Required')
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9/_-]*$/, 'Letters, digits, - / _ only')
  .transform((v) => v.toUpperCase());
const SupportContact = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((v) => v || null);

const CreateBody = z
  .object({
    name: z.string().trim().min(1, 'Required').max(80),
    code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => /^[A-Z][A-Z0-9_]{1,19}$/.test(v), '2 to 20 upper-case letters, digits or _ (e.g. HYUNDAI)'),
    invoiceClientCode: ClientCode,
    supportContact: SupportContact,
  })
  .strict();
const UpdateBody = z
  .object({ name: z.string().trim().min(1).max(80), invoiceClientCode: ClientCode, supportContact: SupportContact })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');
const SuspendBody = z.object({ confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm the suspension' }) }) }).strict();
const LogoBody = z.object({ fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1).max(450_000) }).strict();
const Paise = z.number({ required_error: 'Required' }).int().positive().max(10_000_000_000);
const PricingBody = z.object({ surveyAmountPaise: Paise, kitAmountPaise: Paise, gstMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']).default('INCLUSIVE') }).strict();
const DealerLinkBody = z
  .object({ active: z.boolean(), dealerCode: DealerCode })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');
const DealerListQuery = z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['all', 'active', 'inactive']).default('all') }).strict();
const AddSkusBody = z.object({ chargerSkuIds: z.array(z.string().uuid()).min(1).max(200) }).strict();
const SkuLinkBody = z.object({ active: z.boolean() }).strict();

const InvoiceSettingsBody = z.object({ pattern: z.string().trim().min(1, 'Required').max(60) }).strict();
const OemEmailBody = z
  .object({
    senderName: z.string().trim().max(100).nullish().transform((v) => v || null),
    showLogo: z.boolean(),
    templates: z.record(z.enum(TEMPLATE_KEYS), Template),
  })
  .strict();
const OemTestEmailBody = z.object({ template: z.enum(TEMPLATE_KEYS), to: z.string().email().optional() }).strict();
const UserParams = z.object({ id: z.string().uuid(), userId: z.string().uuid() }).strict();
const DealerParams = z.object({ id: z.string().uuid(), dealerId: z.string().uuid() }).strict();
const DealerUserParams = DealerParams.extend({ userId: z.string().uuid() }).strict();
const NewOemUserBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().min(1, 'Required').max(120) }).strict();
const OemUserPatch = z
  .object({ name: z.string().trim().min(1).max(120), active: z.boolean() })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');

const LOGO_MAX_BYTES = 300 * 1024;

type Tx = Prisma.TransactionClient;
const audit = (tx: Tx, req: Request, action: string, entityType: string, entityId: string, before: object | null, after: object | null) =>
  tx.auditLog.create({
    data: {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action,
      entityType,
      entityId,
      before: (before ?? undefined) as Prisma.InputJsonObject | undefined,
      after: (after ?? undefined) as Prisma.InputJsonObject | undefined,
      ip: req.ip ?? null,
    },
  });

async function loadOem(id: string, db: Tx | typeof prisma = prisma) {
  const o = await db.oem.findUnique({ where: { id } });
  if (!o) throw new HttpError(404, 'NOT_FOUND', 'OEM not found');
  return o;
}
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** /api/v1/oems. Any signed-in role can list OEMs and see logos (OEM switcher); everything else is Admin only. */
export const oemRouter = Router();
// Each OEM settings area has its own permission (Step 5i); the OEM list and logos are for every signed-in user.
const OEMS = requirePermission('settings.oems');
const PRICING = requirePermission('settings.pricing');
const INVOICE = requirePermission('settings.invoice_format');
const EMAIL = requirePermission('settings.email_templates');
const USERS = requirePermission('settings.users');
const DEALERS = requirePermission('settings.dealers');
/** The OEM settings page header and checklist: any OEM settings area opens it. */
const ANY_OEM_SETTING = requirePermission('settings.oems', 'settings.pricing', 'settings.invoice_format', 'settings.email_templates', 'settings.dealers', 'settings.users');

// Every /oems/:id/... route: 403 OEM_FORBIDDEN for an OEM outside the user's access (OEM scope).
// A plain path middleware (not router.param): an async param callback sometimes left the request hanging.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
oemRouter.use('/:id', async (req, _res, next) => {
  try {
    const id = String(req.params.id);
    if (UUID.test(id)) assertOemAllowed(await getOemScope(req), id);
    next();
  } catch (e) {
    next(e);
  }
});

oemRouter.get('/', anySignedIn, validate({ query: none }), async (req, res) => {
  const { allowed } = await getOemScope(req);
  const rows = await prisma.oem.findMany({ where: allowed ? { id: { in: allowed } } : {}, orderBy: [{ status: 'asc' }, { name: 'asc' }], include: { _count: { select: { bookings: true } } } });
  res.json({ items: rows.map((o) => ({ ...oemView(o), bookingCount: o._count.bookings })) });
});

oemRouter.get('/:id/logo', anySignedIn, validate({ params: IdParams, query: none }), async (req, res) => {
  const o = await loadOem(String(req.params.id));
  if (!o.logoPath) throw new HttpError(404, 'NOT_FOUND', 'No logo');
  const ext = o.logoPath.split('.').pop();
  res.type(ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg').set('Cache-Control', 'private, max-age=300').send(await readStored(o.logoPath));
});

/** Setup page: the OEM, its pricing, the unlock checklist and counts. */
oemRouter.get('/:id', ANY_OEM_SETTING, validate({ params: IdParams, query: none }), async (req, res) => {
  const o = await loadOem(String(req.params.id));
  const [pricing, checklist, bookings, invoices, openRequests] = await Promise.all([
    prisma.oemPricing.findUnique({ where: { oemId: o.id } }),
    oemChecklist(o.id),
    prisma.booking.count({ where: { oemId: o.id } }),
    prisma.invoice.count({ where: { oemId: o.id } }),
    openRequestCount(o.id),
  ]);
  res.json({
    oem: oemView(o),
    pricing: {
      surveyAmountPaise: pricing?.surveyAmountPaise != null ? Number(pricing.surveyAmountPaise) : null,
      kitAmountPaise: pricing?.kitAmountPaise != null ? Number(pricing.kitAmountPaise) : null,
      gstMode: pricing?.gstMode ?? null,
    },
    checklist,
    counts: { bookings, invoices, openRequests },
    canDelete: bookings === 0,
    invoiceCodeLocked: invoices > 0,
  });
});

oemRouter.post('/', OEMS, validate({ body: CreateBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CreateBody>;
  try {
    const o = await prisma.$transaction(async (tx) => {
      const created = await tx.oem.create({ data: { name: b.name, code: b.code, invoiceClientCode: b.invoiceClientCode, supportContact: b.supportContact, status: 'DRAFT', createdById: req.user!.id } });
      // Starting copies: the default invoice pattern and the global default email templates.
      await tx.oemInvoiceSettings.create({ data: { oemId: created.id, pattern: DEFAULT_INVOICE_FORMAT, updatedById: req.user!.id } });
      await tx.oemEmailTemplate.createMany({ data: await defaultTemplateRows(created.id, req.user!.id) });
      await audit(tx, req, 'OEM_CREATED', 'oem', created.id, null, { ...oemView(created), invoicePattern: DEFAULT_INVOICE_FORMAT, emailTemplates: 'default copies' });
      return created;
    });
    res.status(201).json(oemView(o));
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, 'DUPLICATE_OEM', 'An OEM with this code or invoice client code already exists');
    throw e;
  }
});

oemRouter.patch('/:id', OEMS, validate({ params: IdParams, body: UpdateBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof UpdateBody>;
  try {
    const o = await prisma.$transaction(async (tx) => {
      const current = await loadOem(String(req.params.id), tx);
      if (b.invoiceClientCode && b.invoiceClientCode !== current.invoiceClientCode && (await tx.invoice.count({ where: { oemId: current.id } })) > 0) {
        throw new HttpError(409, 'INVOICE_CODE_LOCKED', 'Invoices already use this client code; it cannot change');
      }
      if (b.invoiceClientCode && b.invoiceClientCode !== current.invoiceClientCode) {
        const cfg = await tx.oemInvoiceSettings.findUnique({ where: { oemId: current.id } });
        if (cfg) {
          const check = validateOemPattern(cfg.pattern, await invoiceBrand(tx), b.invoiceClientCode, await otherOemPatterns(tx, current.id));
          if (!check.ok) throw new HttpError(422, 'INVALID_PATTERN', check.errors.join('; '), { errors: check.errors });
        }
      }
      const updated = await tx.oem.update({ where: { id: current.id }, data: { ...b, version: { increment: 1 } } });
      const before = oemView(current);
      const after = oemView(updated);
      const keys = (['name', 'invoiceClientCode', 'supportContact'] as const).filter((k) => before[k] !== after[k]);
      if (keys.length) await audit(tx, req, 'OEM_UPDATED', 'oem', current.id, Object.fromEntries(keys.map((k) => [k, before[k]])), Object.fromEntries(keys.map((k) => [k, after[k]])));
      return updated;
    });
    res.json(oemView(o));
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, 'DUPLICATE_OEM', 'Another OEM already uses this invoice client code');
    throw e;
  }
});

/** DRAFT or SUSPENDED -> ACTIVE, only when the checklist passes. */
oemRouter.post('/:id/unlock', OEMS, validate({ params: IdParams, body: none, query: none }), async (req, res) => {
  const o = await prisma.$transaction(async (tx) => {
    const current = await loadOem(String(req.params.id), tx);
    if (current.status === 'ACTIVE') return current;
    const checklist = await oemChecklist(current.id, tx);
    if (!checklist.ok) throw new HttpError(422, 'CHECKLIST_INCOMPLETE', 'Finish the setup checklist before unlocking', { checklist: checklist.items });
    const updated = await tx.oem.update({ where: { id: current.id }, data: { status: 'ACTIVE', version: { increment: 1 } } });
    await audit(tx, req, 'OEM_UNLOCKED', 'oem', current.id, { status: current.status }, { status: 'ACTIVE' });
    return updated;
  });
  res.json(oemView(o));
});

/** ACTIVE -> SUSPENDED: no new bookings or requests; open links, payments and refunds still complete. */
oemRouter.post('/:id/suspend', OEMS, validate({ params: IdParams, body: SuspendBody, query: none }), async (req, res) => {
  const o = await prisma.$transaction(async (tx) => {
    const current = await loadOem(String(req.params.id), tx);
    if (current.status !== 'ACTIVE') throw new HttpError(409, 'NOT_ACTIVE', 'Only an ACTIVE OEM can be suspended');
    const open = await openRequestCount(current.id, tx);
    const updated = await tx.oem.update({ where: { id: current.id }, data: { status: 'SUSPENDED', version: { increment: 1 } } });
    await audit(tx, req, 'OEM_SUSPENDED', 'oem', current.id, { status: 'ACTIVE' }, { status: 'SUSPENDED', openRequests: open });
    return updated;
  });
  res.json(oemView(o));
});

/** Only an OEM without bookings can be deleted (with its dealers, SKU links, settings and upload history). */
oemRouter.delete('/:id', OEMS, validate({ params: IdParams, query: none }), async (req, res) => {
  await prisma.$transaction(async (tx) => {
    const current = await loadOem(String(req.params.id), tx);
    const bookings = await tx.booking.count({ where: { oemId: current.id } });
    if (bookings > 0) throw new HttpError(409, 'OEM_IN_USE', `${current.name} has ${bookings} booking(s) and cannot be deleted. Suspend it instead.`);
    // Users are never hard-deleted (audit history), so an OEM with users stays; suspend it instead.
    const users = await tx.user.count({ where: { oemId: current.id } });
    if (users > 0) throw new HttpError(409, 'OEM_HAS_USERS', `${current.name} has ${users} user(s) and cannot be deleted. Suspend it instead.`);
    await tx.dealer.deleteMany({ where: { oemId: current.id } }); // no bookings, so its dealers can go
    await tx.oemChargerSku.deleteMany({ where: { oemId: current.id } });
    await tx.dealerImport.deleteMany({ where: { oemId: current.id } });
    await tx.invoiceCounter.deleteMany({ where: { oemId: current.id } });
    await tx.user.updateMany({ where: { preferredOemId: current.id }, data: { preferredOemId: null } });
    await tx.oem.delete({ where: { id: current.id } }); // pricing, invoice settings, email templates and user_oem_access cascade
    await audit(tx, req, 'OEM_DELETED', 'oem', current.id, oemView(current), null);
  });
  res.json({ ok: true });
});

oemRouter.post('/:id/logo', OEMS, validate({ params: IdParams, body: LogoBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof LogoBody>;
  const current = await loadOem(String(req.params.id));
  const buf = Buffer.from(b.contentBase64, 'base64');
  if (buf.length > LOGO_MAX_BYTES) throw new HttpError(413, 'LOGO_TOO_LARGE', `The logo must be at most ${LOGO_MAX_BYTES / 1024} KB`);
  // Checked by content, not by name. SVG is not accepted (it can carry scripts).
  const ext = buf[0] === 0x89 && buf.subarray(1, 4).toString() === 'PNG' ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : null;
  if (!ext) throw new HttpError(415, 'LOGO_TYPE_NOT_ALLOWED', 'Use a PNG, JPEG or WebP image');
  const { relPath } = await saveFile(`oems/${current.id}/logo-${Date.now()}.${ext}`, buf);
  const o = await prisma.$transaction(async (tx) => {
    const updated = await tx.oem.update({ where: { id: current.id }, data: { logoPath: relPath, version: { increment: 1 } } });
    await audit(tx, req, 'OEM_LOGO_UPDATED', 'oem', current.id, { logoPath: current.logoPath }, { logoPath: relPath, fileName: b.fileName, bytes: buf.length });
    return updated;
  });
  res.json(oemView(o));
});

/** The OEM's Survey/Kit prices and GST mode (required to unlock; no global amounts). Versioned with history. */
oemRouter.put('/:id/pricing', PRICING, validate({ params: IdParams, body: PricingBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof PricingBody>;
  const oemId = String(req.params.id);
  await loadOem(oemId);
  const data = { surveyAmountPaise: BigInt(b.surveyAmountPaise), kitAmountPaise: BigInt(b.kitAmountPaise), gstMode: b.gstMode };
  const view = (p: { surveyAmountPaise: bigint; kitAmountPaise: bigint; gstMode: string } | null) =>
    p ? { surveyAmountPaise: Number(p.surveyAmountPaise), kitAmountPaise: Number(p.kitAmountPaise), gstMode: p.gstMode } : null;
  await prisma.$transaction(async (tx) => {
    const before = await tx.oemPricing.findUnique({ where: { oemId } });
    await tx.oemPricing.upsert({ where: { oemId }, create: { oemId, ...data, updatedById: req.user!.id }, update: { ...data, updatedById: req.user!.id, version: { increment: 1 } } });
    await tx.settingsHistory.create({ data: { key: `oem:${oemId}:pricing`, oldValue: (view(before) ?? undefined) as Prisma.InputJsonObject | undefined, newValue: view(data) as Prisma.InputJsonObject, changedById: req.user!.id } });
    await audit(tx, req, 'OEM_PRICING_UPDATED', 'oem', oemId, view(before), view(data));
  });
  res.json({ ok: true });
});

/* ---------- invoice numbering of an OEM ---------- */

async function invoiceSettingsView(oemId: string) {
  const [oem, cfg, brand, others] = await Promise.all([
    loadOem(oemId),
    prisma.oemInvoiceSettings.findUnique({ where: { oemId } }),
    invoiceBrand(),
    prisma.$transaction((tx) => otherOemPatterns(tx, oemId)),
  ]);
  const pattern = cfg?.pattern ?? null;
  const fy = financialYear(new Date());
  const counter = await prisma.invoiceCounter.findUnique({ where: { oemId_fy: { oemId, fy } } });
  return {
    pattern,
    version: cfg?.version ?? null,
    updatedAt: cfg?.updatedAt ?? null,
    updatedBy: cfg?.updatedById ? ((await prisma.user.findUnique({ where: { id: cfg.updatedById }, select: { name: true } }))?.name ?? null) : null,
    brand,
    client: oem.invoiceClientCode,
    currentFy: fy,
    nextNumber: pattern ? renderInvoiceNumber(pattern, { brand, client: oem.invoiceClientCode, fy, seq: (counter?.lastSeq ?? 0) + 1 }) : null,
    check: pattern ? validateOemPattern(pattern, brand, oem.invoiceClientCode, others) : null,
    otherOems: others,
  };
}

oemRouter.get('/:id/invoice-settings', INVOICE, validate({ params: IdParams, query: none }), async (req, res) => {
  res.json(await invoiceSettingsView(String(req.params.id)));
});

/**
 * Tokens {BRAND} {CLIENT} {FY} {SEQ:n} and fixed text; <= 16 characters; must never be able to produce
 * another OEM's number. Applies to new invoices only (the version is stored on each invoice); the
 * (OEM, FY) counter never resets.
 */
oemRouter.put('/:id/invoice-settings', INVOICE, validate({ params: IdParams, body: InvoiceSettingsBody, query: none }), async (req, res) => {
  const { pattern } = req.body as z.infer<typeof InvoiceSettingsBody>;
  const oemId = String(req.params.id);
  await prisma.$transaction(async (tx) => {
    // Serialise pattern saves so two OEMs cannot pass the collision check at the same moment.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('oem-invoice-patterns'))`;
    const oem = await loadOem(oemId, tx);
    const check = validateOemPattern(pattern, await invoiceBrand(tx), oem.invoiceClientCode, await otherOemPatterns(tx, oemId));
    if (!check.ok) throw new HttpError(422, 'INVALID_PATTERN', check.errors.join('; '), { errors: check.errors, example: check.example, clashes: check.clashes });
    const before = await tx.oemInvoiceSettings.findUnique({ where: { oemId } });
    if (before?.pattern === pattern) return;
    await tx.oemInvoiceSettings.upsert({ where: { oemId }, create: { oemId, pattern, updatedById: req.user!.id }, update: { pattern, updatedById: req.user!.id, version: { increment: 1 } } });
    await tx.settingsHistory.create({ data: { key: `oem:${oemId}:invoice_pattern`, oldValue: before ? { pattern: before.pattern, version: before.version } : undefined, newValue: { pattern, version: (before?.version ?? 0) + 1 }, changedById: req.user!.id } });
    await audit(tx, req, 'OEM_INVOICE_PATTERN_UPDATED', 'oem', oemId, before ? { pattern: before.pattern, version: before.version } : null, { pattern, version: (before?.version ?? 0) + 1 });
  });
  res.json(await invoiceSettingsView(oemId));
});

/* ---------- email templates of an OEM ---------- */

oemRouter.get('/:id/email', EMAIL, validate({ params: IdParams, query: none }), async (req, res) => {
  const o = await loadOem(String(req.params.id));
  const e = await loadOemTemplates(o.id);
  res.json({
    from: process.env.NOREPLY_FROM ?? '',
    senderName: e.senderName,
    showLogo: e.showLogo,
    hasLogo: !!e.logoPath,
    supportContact: e.templates.supportContact,
    oemSupportContact: e.oemSupportContact,
    templates: Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, { ...e.templates[k], version: e.versions[k] ?? null }])),
    labels: TEMPLATE_LABELS,
    starters: THREAD_STARTERS,
    inThreadSubject: IN_THREAD_SUBJECT,
    subjectWarning: SUBJECT_WARNING,
    placeholders: PLACEHOLDERS,
  });
});

/** The OEM's templates, sender display name and logo switch. Every changed template is versioned and audited. */
oemRouter.put('/:id/email', EMAIL, validate({ params: IdParams, body: OemEmailBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof OemEmailBody>;
  const problems: Record<string, string[]> = {};
  for (const [k, tpl] of Object.entries(b.templates)) {
    const bad = unknownPlaceholders(`${tpl.subject} ${tpl.body}`);
    if (bad.length) problems[k] = bad.map((p) => `{${p}}`);
  }
  if (Object.keys(problems).length) throw new HttpError(422, 'UNKNOWN_PLACEHOLDER', 'Unknown placeholders in a template', { problems });
  const oemId = String(req.params.id);
  const changed = await prisma.$transaction(async (tx) => {
    const oem = await loadOem(oemId, tx);
    const out: string[] = [];
    if (oem.emailSenderName !== b.senderName || oem.emailShowLogo !== b.showLogo) {
      await tx.oem.update({ where: { id: oemId }, data: { emailSenderName: b.senderName, emailShowLogo: b.showLogo, version: { increment: 1 } } });
      await audit(tx, req, 'OEM_EMAIL_SETTINGS_UPDATED', 'oem', oemId, { senderName: oem.emailSenderName, showLogo: oem.emailShowLogo }, { senderName: b.senderName, showLogo: b.showLogo });
      out.push('sender');
    }
    for (const [key, tpl] of Object.entries(b.templates) as [TemplateKey, z.infer<typeof Template>][]) {
      const before = await tx.oemEmailTemplate.findUnique({ where: { oemId_templateKey: { oemId, templateKey: key } } });
      if (before && before.subject === tpl.subject && before.body === tpl.body && before.keepInThread === tpl.keepInThread) continue;
      const data = { subject: tpl.subject, body: tpl.body, keepInThread: tpl.keepInThread, updatedById: req.user!.id };
      const after = await tx.oemEmailTemplate.upsert({ where: { oemId_templateKey: { oemId, templateKey: key } }, create: { oemId, templateKey: key, ...data }, update: { ...data, version: { increment: 1 } } });
      const view = (t: { subject: string; body: string; keepInThread: boolean; version: number } | null) => (t ? { subject: t.subject, body: t.body, keepInThread: t.keepInThread, version: t.version } : null);
      await tx.settingsHistory.create({ data: { key: `oem:${oemId}:email:${key}`, oldValue: view(before) ?? undefined, newValue: view(after)!, changedById: req.user!.id } });
      await audit(tx, req, 'OEM_EMAIL_TEMPLATE_UPDATED', 'oem_email_template', after.id, view(before), { templateKey: key, ...view(after)! });
      out.push(key);
    }
    return out;
  });
  res.json({ changed });
});

/** 2-email test thread with this OEM's templates, sender name and logo (Mailpit in dev). */
oemRouter.post('/:id/email/test', EMAIL, validate({ params: IdParams, body: OemTestEmailBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof OemTestEmailBody>;
  const o = await loadOem(String(req.params.id));
  const email = await loadOemTemplates(o.id);
  res.json(await sendTestThread({ templates: email.templates, template: b.template, to: b.to ?? req.user!.email, gstRate: await getGstRate(), oem: { name: o.name, email } }));
});

/* ---------- users of an OEM (OEM_USER; managed only by the BrightBlu ADMIN) ---------- */

oemRouter.get('/:id/users', USERS, validate({ params: IdParams, query: none }), async (req, res) => {
  const o = await loadOem(String(req.params.id));
  const users = await prisma.user.findMany({ where: { oemId: o.id, orgType: 'OEM' }, orderBy: [{ active: 'desc' }, { name: 'asc' }] });
  res.json({ items: users.map(userView) });
});

/** "Invite" in test mode = create the user; they sign in with TEST_USER_PASSWORD. OEM_ADMIN is on hold. */
oemRouter.post('/:id/users', USERS, validate({ params: IdParams, body: NewOemUserBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof NewOemUserBody>;
  const o = await loadOem(String(req.params.id));
  const passwordHash = await testPasswordHash();
  try {
    const u = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email: b.email, name: b.name, role: 'OEM_USER', orgType: 'OEM', oemId: o.id, passwordHash } });
      await audit(tx, req, 'USER_CREATED', 'user', created.id, null, { email: created.email, name: created.name, role: created.role, orgType: created.orgType, oemId: o.id });
      return created;
    });
    res.status(201).json(userView(u));
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, 'DUPLICATE_EMAIL', 'A user with this email already exists');
    throw e;
  }
});

oemRouter.patch('/:id/users/:userId', USERS, validate({ params: UserParams, body: OemUserPatch, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof OemUserPatch>;
  const oemId = String(req.params.id);
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id: String(req.params.userId), oemId, orgType: 'OEM' } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found for this OEM');
    const updated = await tx.user.update({ where: { id: current.id }, data: b });
    const keys = (['name', 'active'] as const).filter((k) => k in b && current[k] !== updated[k]);
    if (keys.length) {
      const action = keys.includes('active') ? (updated.active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED') : 'USER_UPDATED';
      await audit(tx, req, action, 'user', current.id, Object.fromEntries(keys.map((k) => [k, current[k]])), Object.fromEntries(keys.map((k) => [k, updated[k]])));
    }
    return updated;
  });
  res.json(userView(u));
});

/* ---------- users of a dealer (DEALER_USER; managed only by the BrightBlu ADMIN) ---------- */

async function loadOemDealer(oemId: string, dealerId: string) {
  const d = await prisma.dealer.findFirst({ where: { id: dealerId, oemId } });
  if (!d) throw new HttpError(404, 'NOT_FOUND', 'Dealer not found for this OEM');
  return d;
}

oemRouter.get('/:id/dealers/:dealerId/users', USERS, validate({ params: DealerParams, query: none }), async (req, res) => {
  const d = await loadOemDealer(String(req.params.id), String(req.params.dealerId));
  const users = await prisma.user.findMany({ where: { dealerId: d.id, orgType: 'DEALER' }, orderBy: [{ active: 'desc' }, { name: 'asc' }] });
  res.json({ dealer: { id: d.id, name: d.name, dealerCode: d.dealerCode }, items: users.map(userView) });
});

/** Test-mode "invite" = create the user; they sign in with TEST_USER_PASSWORD and see only this dealer. */
oemRouter.post('/:id/dealers/:dealerId/users', USERS, validate({ params: DealerParams, body: NewOemUserBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof NewOemUserBody>;
  const d = await loadOemDealer(String(req.params.id), String(req.params.dealerId));
  const passwordHash = await testPasswordHash();
  try {
    const u = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email: b.email, name: b.name, role: 'DEALER_USER', orgType: 'DEALER', oemId: d.oemId, dealerId: d.id, passwordHash } });
      await audit(tx, req, 'USER_CREATED', 'user', created.id, null, { email: created.email, name: created.name, role: created.role, orgType: created.orgType, oemId: d.oemId, dealerId: d.id });
      return created;
    });
    res.status(201).json(userView(u));
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, 'DUPLICATE_EMAIL', 'A user with this email already exists');
    throw e;
  }
});

oemRouter.patch('/:id/dealers/:dealerId/users/:userId', USERS, validate({ params: DealerUserParams, body: OemUserPatch, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof OemUserPatch>;
  const d = await loadOemDealer(String(req.params.id), String(req.params.dealerId));
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id: String(req.params.userId), dealerId: d.id, orgType: 'DEALER' } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found for this dealer');
    const updated = await tx.user.update({ where: { id: current.id }, data: b });
    const keys = (['name', 'active'] as const).filter((k) => k in b && current[k] !== updated[k]);
    if (keys.length) {
      const action = keys.includes('active') ? (updated.active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED') : 'USER_UPDATED';
      await audit(tx, req, action, 'user', current.id, Object.fromEntries(keys.map((k) => [k, current[k]])), Object.fromEntries(keys.map((k) => [k, updated[k]])));
    }
    return updated;
  });
  res.json(userView(u));
});

/* ---------- dealers of an OEM (OEM-owned; add one via POST /dealer-master or upload) ---------- */

oemRouter.get('/:id/dealers', DEALERS, validate({ params: IdParams, query: DealerListQuery }), async (req, res) => {
  const q = DealerListQuery.parse(req.query);
  const oemId = String(req.params.id);
  const c = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const dealers = await prisma.dealer.findMany({
    where: {
      oemId,
      ...(q.status === 'active' ? { active: true } : q.status === 'inactive' ? { active: false } : {}),
      ...(c ? { OR: [{ dealerCode: c }, { name: c }, { gstin: c }, { city: c }] } : {}),
    },
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    take: 500,
    include: { _count: { select: { bookings: true } } },
  });
  res.json({ items: dealers.map(({ _count, ...d }) => ({ ...d, bookings: _count.bookings })) });
});

/** Activate/deactivate one of the OEM's dealers or change its code. */
oemRouter.patch('/:id/dealers/:linkId', DEALERS, validate({ params: LinkParams, body: DealerLinkBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof DealerLinkBody>;
  try {
    const dealer = await prisma.$transaction(async (tx) => {
      const current = await tx.dealer.findFirst({ where: { id: String(req.params.linkId), oemId: String(req.params.id) } });
      if (!current) throw new HttpError(404, 'NOT_FOUND', 'Dealer not found for this OEM');
      const updated = await tx.dealer.update({ where: { id: current.id }, data: { ...(b.active !== undefined ? { active: b.active } : {}), ...(b.dealerCode ? { dealerCode: b.dealerCode } : {}), version: { increment: 1 } } });
      const keys = (['active', 'dealerCode'] as const).filter((k) => current[k] !== updated[k]);
      if (keys.length) {
        const action = keys.length === 1 && keys[0] === 'active' ? (updated.active ? 'DEALER_ACTIVATED' : 'DEALER_DEACTIVATED') : 'DEALER_UPDATED';
        await audit(tx, req, action, 'dealer', current.id, Object.fromEntries(keys.map((k) => [k, current[k]])), Object.fromEntries(keys.map((k) => [k, updated[k]])));
      }
      return updated;
    });
    res.json({ id: dealer.id, active: dealer.active, dealerCode: dealer.dealerCode });
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, 'DUPLICATE_DEALER_CODE', 'This OEM already uses this dealer code');
    throw e;
  }
});

/* ---------- charger SKUs of an OEM ---------- */

/** Every SKU in the master with whether (and how) it is enabled for this OEM. */
oemRouter.get('/:id/charger-skus', OEMS, validate({ params: IdParams, query: none }), async (req, res) => {
  const oemId = String(req.params.id);
  const skus = await prisma.chargerSku.findMany({ orderBy: [{ active: 'desc' }, { skuCode: 'asc' }], include: { oemLinks: { where: { oemId } } } });
  res.json({ items: skus.map(({ oemLinks, ...s }) => ({ ...skuView(s), linkId: oemLinks[0]?.id ?? null, linked: !!oemLinks[0], linkActive: oemLinks[0]?.active ?? false })) });
});

oemRouter.post('/:id/charger-skus', OEMS, validate({ params: IdParams, body: AddSkusBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof AddSkusBody>;
  const oemId = String(req.params.id);
  await loadOem(oemId);
  const n = await prisma.$transaction(async (tx) => {
    let added = 0;
    for (const chargerSkuId of b.chargerSkuIds) {
      const sku = await tx.chargerSku.findUnique({ where: { id: chargerSkuId }, select: { skuCode: true } });
      if (!sku) throw new HttpError(422, 'UNKNOWN_SKU', 'Charger SKU not found');
      const existing = await tx.oemChargerSku.findUnique({ where: { oemId_chargerSkuId: { oemId, chargerSkuId } } });
      if (existing) continue;
      const link = await tx.oemChargerSku.create({ data: { oemId, chargerSkuId } });
      await audit(tx, req, 'OEM_SKU_LINKED', 'oem_charger_sku', link.id, null, { oemId, chargerSkuId, skuCode: sku.skuCode });
      added++;
    }
    return added;
  });
  res.status(201).json({ linked: n });
});

oemRouter.patch('/:id/charger-skus/:linkId', OEMS, validate({ params: LinkParams, body: SkuLinkBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof SkuLinkBody>;
  const link = await prisma.$transaction(async (tx) => {
    const current = await tx.oemChargerSku.findFirst({ where: { id: String(req.params.linkId), oemId: String(req.params.id) } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'SKU link not found');
    if (current.active === b.active) return current;
    const updated = await tx.oemChargerSku.update({ where: { id: current.id }, data: { active: b.active } });
    await audit(tx, req, b.active ? 'OEM_SKU_ACTIVATED' : 'OEM_SKU_DEACTIVATED', 'oem_charger_sku', current.id, { active: current.active }, { active: b.active });
    return updated;
  });
  res.json({ linkId: link.id, active: link.active });
});
