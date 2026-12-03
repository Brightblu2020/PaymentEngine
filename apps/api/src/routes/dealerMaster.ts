import { ZOHO_DEALER_FIELDS, enqueueDealerSync } from '../services/dealerZoho.js';
import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { commitImport, previewImport, readDealerFile, rejectedCsv, templateCsv, templateXlsx, validateRow, type RawRow } from '../services/dealerImport.js';

const ListQuery = z
  .object({
    q: z.string().trim().max(100).optional(),
    oemId: z.string().uuid().optional(),
    status: z.enum(['all', 'active', 'inactive']).default('all'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();
const IdParams = z.object({ id: z.string().uuid() });
const ImportsQuery = z.object({ oemId: z.string().uuid().optional() }).strict();
const FileBody = z
  .object({
    /** The OEM the upload is for: every valid row is linked to it with its dealer_code. */
    oemId: z.string().uuid(),
    fileName: z.string().trim().min(1).max(200),
    contentBase64: z.string().min(1).max(8_000_000),
    deactivateMissing: z.boolean().default(false),
  })
  .strict();
const EditBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    gstin: z.string().trim().max(20),
    emails: z.array(z.string()).min(1).max(20),
    phone: z.string().trim().max(20).nullable().optional(),
    billingAddress: z.string().trim().min(1).max(500),
    city: z.string().trim().max(80).nullable().optional(),
    state: z.string().trim().min(1).max(80),
    pincode: z.string().trim().max(10).nullable().optional(),
    active: z.boolean(),
  })
  .strict();

/**
 * Dealers (Admin). Dealers are OEM-owned: the list filters by ?oemId (OEM settings → Dealers),
 * create/edit work on one OEM's dealer, and the upload is per OEM. Mounted with requireRole('ADMIN').
 */
export const dealerMasterRouter = Router();

dealerMasterRouter.get('/', validate({ query: ListQuery }), async (req, res) => {
  const q = ListQuery.parse(req.query);
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const where: Prisma.DealerWhereInput = {
    ...(q.oemId ? { oemId: q.oemId } : {}),
    ...(q.status === 'active' ? { active: true } : q.status === 'inactive' ? { active: false } : {}),
    ...(contains ? { OR: [{ name: contains }, { gstin: contains }, { city: contains }, { dealerCode: contains }] } : {}),
  };
  const oemOnly = q.oemId ? { oemId: q.oemId } : {};
  const [total, items, active, inactive] = await Promise.all([
    prisma.dealer.count({ where }),
    prisma.dealer.findMany({ where, orderBy: [{ active: 'desc' }, { name: 'asc' }], skip: (q.page - 1) * 20, take: 20, include: { _count: { select: { bookings: true } }, oem: { select: { id: true, name: true, code: true } } } }),
    prisma.dealer.count({ where: { ...oemOnly, active: true } }),
    prisma.dealer.count({ where: { ...oemOnly, active: false } }),
  ]);
  res.json({
    page: q.page,
    total,
    totalPages: Math.max(1, Math.ceil(total / 20)),
    summary: { active, inactive },
    items: items.map(({ _count, ...d }) => ({ ...d, bookings: _count.bookings })),
  });
});

const CreateBody = EditBody.extend({ oemId: z.string().uuid(), dealerCode: z.string().trim().min(1).max(40) }).omit({ active: true }).strict();

/** Add one dealer to an OEM (OEM settings → Dealers). Same rules as the upload; code unique per OEM. */
dealerMasterRouter.post('/', validate({ body: CreateBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CreateBody>;
  await assertOem(b.oemId);
  const raw: RawRow = { dealer_code: b.dealerCode, dealer_name: b.name, gstin: b.gstin, emails: b.emails.join(';'), phone: b.phone ?? '', billing_address: b.billingAddress, city: b.city ?? '', state: b.state, pincode: b.pincode ?? '' };
  const { errors, dealer } = validateRow(raw);
  if (errors.length || !dealer) throw new HttpError(422, 'INVALID_DEALER', errors.join('; '), { errors });
  try {
    const created = await prisma.$transaction(async (tx) => {
      const d = await tx.dealer.create({ data: { oemId: b.oemId, dealerCode: dealer.dealerCode, name: dealer.name, gstin: dealer.gstin, emails: dealer.emails, phone: dealer.phone, billingAddress: dealer.billingAddress, city: dealer.city, state: dealer.state, pincode: dealer.pincode } });
      await enqueueDealerSync(tx, d.id);
      await tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'DEALER_CREATED', entityType: 'dealer', entityId: d.id, after: { oemId: b.oemId, dealerCode: d.dealerCode, name: d.name, gstin: d.gstin }, ip: req.ip } });
      return d;
    });
    res.status(201).json({ id: created.id, dealerCode: created.dealerCode });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'DUPLICATE_DEALER_CODE', `This OEM already has dealer code ${dealer.dealerCode}`);
    throw e;
  }
});

dealerMasterRouter.patch('/:id', validate({ params: IdParams, body: EditBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const b = req.body as z.infer<typeof EditBody>;
  const current = await prisma.dealer.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'NOT_FOUND', 'Dealer not found');
  // Same rules as the upload (GSTIN format and state code, emails, phone, pincode).
  const raw: RawRow = {
    dealer_code: current.dealerCode,
    dealer_name: b.name,
    gstin: b.gstin,
    emails: b.emails.join(';'),
    phone: b.phone ?? '',
    billing_address: b.billingAddress,
    city: b.city ?? '',
    state: b.state,
    pincode: b.pincode ?? '',
  };
  const { errors, dealer } = validateRow(raw);
  if (errors.length || !dealer) throw new HttpError(422, 'INVALID_DEALER', errors.join('; '), { errors });
  const next = { name: dealer.name, gstin: dealer.gstin, emails: dealer.emails, phone: dealer.phone, billingAddress: dealer.billingAddress, city: dealer.city, state: dealer.state, pincode: dealer.pincode, active: b.active };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    const old = current[k as keyof typeof current];
    if (JSON.stringify(old) !== JSON.stringify(v)) {
      before[k] = old;
      after[k] = v;
    }
  }
  if (Object.keys(after).length === 0) return res.json({ id, changed: [] });
  const zohoChanged = ZOHO_DEALER_FIELDS.some((k) => k in after);
  await prisma.$transaction([
    prisma.dealer.update({ where: { id }, data: next }),
    // A change to a field Zoho holds re-syncs the dealer's Zoho contact.
    ...(zohoChanged ? [prisma.job.create({ data: { type: 'SYNC_DEALER_ZOHO', refId: id, nextRunAt: new Date() } })] : []),
    prisma.auditLog.create({
      data: {
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'active' in after && Object.keys(after).length === 1 ? (b.active ? 'DEALER_ACTIVATED' : 'DEALER_DEACTIVATED') : 'DEALER_UPDATED',
        entityType: 'dealer',
        entityId: id,
        before: before as Prisma.InputJsonObject,
        after: after as Prisma.InputJsonObject,
        ip: req.ip,
      },
    }),
  ]);
  res.json({ id, changed: Object.keys(after) });
});

dealerMasterRouter.get('/template.csv', validate({ query: none }), (_req, res) => {
  res.type('text/csv; charset=utf-8').attachment('dealer-master-template.csv').send(templateCsv());
});

dealerMasterRouter.get('/template.xlsx', validate({ query: none }), async (_req, res) => {
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('dealer-master-template.xlsx').send(await templateXlsx());
});

const assertOem = async (oemId: string) => {
  if (!(await prisma.oem.findUnique({ where: { id: oemId }, select: { id: true } }))) throw new HttpError(422, 'INVALID_OEM', 'OEM not found');
};

/** Validates the file and shows what would happen. Writes nothing. */
dealerMasterRouter.post('/import/preview', validate({ body: FileBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof FileBody>;
  const rows = await readDealerFile(b.fileName, Buffer.from(b.contentBase64, 'base64'));
  await assertOem(b.oemId);
  const p = await previewImport(rows, b.deactivateMissing, b.oemId);
  res.json({ summary: p.summary, rows: p.rows.map(({ dealer: _d, ...r }) => r), toDeactivate: p.toDeactivate.map((d) => ({ dealerCode: d.dealerCode, name: d.name })) });
});

/** Re-validates on the server and applies the valid rows. */
dealerMasterRouter.post('/import/commit', validate({ body: FileBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof FileBody>;
  const rows = await readDealerFile(b.fileName, Buffer.from(b.contentBase64, 'base64'));
  await assertOem(b.oemId);
  res.status(201).json(await commitImport(b.fileName, rows, b.deactivateMissing, b.oemId, req.user!, req.ip));
});

dealerMasterRouter.get('/imports', validate({ query: ImportsQuery }), async (req, res) => {
  const q = ImportsQuery.parse(req.query);
  const items = await prisma.dealerImport.findMany({ where: q.oemId ? { oemId: q.oemId } : {}, orderBy: { createdAt: 'desc' }, take: 20, include: { uploadedBy: { select: { name: true } }, oem: { select: { name: true } } } });
  res.json({ items: items.map(({ rejectedRows: _r, uploadedBy, oem, ...i }) => ({ ...i, oemName: oem.name, uploadedBy: uploadedBy.name })) });
});

dealerMasterRouter.get('/imports/:id/rejected.csv', validate({ params: IdParams, query: none }), async (req, res) => {
  const imp = await prisma.dealerImport.findUnique({ where: { id: String(req.params.id) } });
  if (!imp) throw new HttpError(404, 'NOT_FOUND', 'Import not found');
  const rows = (imp.rejectedRows ?? []) as { rowNumber: number; values: RawRow; errors: string[] }[];
  res.type('text/csv; charset=utf-8').attachment(`rejected-rows-${imp.createdAt.toISOString().slice(0, 10)}.csv`).send(rejectedCsv(rows));
});
