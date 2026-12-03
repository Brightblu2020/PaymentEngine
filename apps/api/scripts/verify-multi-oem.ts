/**
 * Migration check (Step 5g, kept up to date with 5h dealers, 5i allocations and 6a Zoho documents). Read only.
 *   --snapshot <file.json>  save row counts (run BEFORE migrating)
 *   --compare  <file.json>  compare counts with the snapshot and check every link (run AFTER migrating)
 * Exits with code 1 when any count dropped or any link is broken.
 * Uses DATABASE_URL (npm script runs it as the DB owner).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const TABLES = ['oems', 'dealers', 'charger_skus', 'bookings', 'booking_stages', 'payment_requests', 'payments', 'payment_allocations', 'invoices', 'zoho_documents', 'refunds', 'follow_ups', 'email_logs', 'commissionings', 'commissioning_photos', 'reconciliation_items', 'jobs', 'audit_logs'] as const;

async function counts() {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    // `invoices` was moved into zoho_documents in Step 6a; a table that does not exist is skipped.
    const exists = (await prisma.$queryRawUnsafe<{ t: string | null }[]>(`SELECT to_regclass('public.${t}')::text AS t`))[0]!.t;
    if (exists) out[t] = Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`))[0]!.n);
  }
  if (out.zoho_documents !== undefined) out.zoho_invoices = Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM zoho_documents WHERE type = 'INVOICE'`))[0]!.n);
  return out;
}

/** Each query returns the number of broken rows. */
const LINK_CHECKS: [string, string][] = [
  ['bookings without 2 stages', `SELECT count(*) FROM bookings b WHERE (SELECT count(*) FROM booking_stages s WHERE s.booking_id = b.id) <> 2`],
  ['bookings missing public_id / oem_booking_id', `SELECT count(*) FROM bookings WHERE public_id IS NULL OR oem_booking_id IS NULL OR oem_id IS NULL`],
  ['bookings whose dealer belongs to another OEM', `SELECT count(*) FROM bookings b JOIN dealers d ON d.id = b.dealer_id WHERE d.oem_id <> b.oem_id`],
  ['bookings whose SKU is not linked to their OEM', `SELECT count(*) FROM bookings b WHERE NOT EXISTS (SELECT 1 FROM oem_charger_skus x WHERE x.oem_id = b.oem_id AND x.charger_sku_id = b.charger_sku_id)`],
  ['stages without booking', `SELECT count(*) FROM booking_stages s LEFT JOIN bookings b ON b.id = s.booking_id WHERE b.id IS NULL`],
  ['payment requests without stage', `SELECT count(*) FROM payment_requests r LEFT JOIN booking_stages s ON s.id = r.booking_stage_id WHERE s.id IS NULL`],
  ['payments with neither a stage nor an allocation', `SELECT count(*) FROM payments p WHERE p.booking_stage_id IS NULL AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id)`],
  ['captured payments without an allocation', `SELECT count(*) FROM payments p WHERE p.status <> 'FAILED' AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id)`],
  ['allocations above their payment', `SELECT count(*) FROM payments p WHERE (SELECT coalesce(sum(a.amount_paise), 0) FROM payment_allocations a WHERE a.payment_id = p.id) > p.amount_paise`],
  ['tax invoices without payment', `SELECT count(*) FROM zoho_documents i LEFT JOIN payments p ON p.id = i.payment_id WHERE i.type = 'INVOICE' AND p.id IS NULL`],
  ['tax invoices whose allocation is missing or of another payment', `SELECT count(*) FROM zoho_documents i LEFT JOIN payment_allocations a ON a.id = i.payment_allocation_id WHERE i.type = 'INVOICE' AND (a.id IS NULL OR a.payment_id <> i.payment_id)`],
  ['tax invoices whose OEM or booking differs from the stage', `SELECT count(*) FROM zoho_documents i JOIN booking_stages s ON s.id = i.booking_stage_id JOIN bookings b ON b.id = s.booking_id WHERE i.type = 'INVOICE' AND (b.oem_id <> i.oem_id OR i.booking_id <> b.id)`],
  ['two tax invoices for one allocation', `SELECT count(*) FROM (SELECT payment_allocation_id FROM zoho_documents WHERE type = 'INVOICE' GROUP BY 1 HAVING count(*) > 1) x`],
  ['refunds without payment', `SELECT count(*) FROM refunds r LEFT JOIN payments p ON p.id = r.payment_id WHERE p.id IS NULL`],
  ['refunds whose allocation is of another payment', `SELECT count(*) FROM refunds r JOIN payment_allocations a ON a.id = r.allocation_id WHERE a.payment_id <> r.payment_id`],
  ['commissionings without booking', `SELECT count(*) FROM commissionings c LEFT JOIN bookings b ON b.id = c.booking_id WHERE b.id IS NULL`],
  ['follow-ups with a lost booking', `SELECT count(*) FROM follow_ups f WHERE f.booking_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = f.booking_id)`],
  ['email logs with a lost booking', `SELECT count(*) FROM email_logs e WHERE e.booking_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = e.booking_id)`],
];

async function main() {
  const [mode, file] = process.argv.slice(2);
  if (!file || (mode !== '--snapshot' && mode !== '--compare')) {
    console.error('Usage: verify-multi-oem --snapshot <file.json> | --compare <file.json>');
    process.exit(2);
  }
  const now = await counts();
  if (mode === '--snapshot') {
    await writeFile(file, JSON.stringify(now, null, 2));
    console.table(now);
    console.log(`Snapshot saved to ${file}`);
    return;
  }
  const before = JSON.parse(await readFile(file, 'utf8')) as Record<string, number>;
  let failed = false;
  const rows: { table: string; before: number | null; after: number | undefined; status: string }[] = TABLES.map((t) => {
    // Step 6a: the invoices table is gone; its rows must all be in zoho_documents as INVOICE.
    const moved = t === 'invoices' && now.invoices === undefined;
    const after = moved ? now.zoho_invoices : now[t];
    const lost = t !== 'audit_logs' && t !== 'jobs' && (after ?? 0) < (before[t] ?? 0);
    if (lost) failed = true;
    return { table: moved ? 'invoices → zoho_documents (INVOICE)' : t, before: before[t] ?? null, after, status: lost ? 'LOST ROWS' : 'ok' };
  });
  for (const [t, n] of [['oem_charger_skus', 'charger_skus']] as const) {
    const c = Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`))[0]!.n);
    const ok = c >= (before[n] ?? 0);
    if (!ok) failed = true;
    rows.push({ table: t, before: null, after: c, status: ok ? `ok (≥ ${n} before)` : 'MISSING LINKS' });
  }
  console.table(rows);
  const links = [];
  for (const [label, sql] of LINK_CHECKS) {
    const n = Number((await prisma.$queryRawUnsafe<{ count: bigint }[]>(sql))[0]!.count);
    if (n > 0) failed = true;
    links.push({ check: label, broken: n });
  }
  console.table(links);
  console.log(failed ? 'VERIFY FAILED' : 'VERIFY OK: no rows lost, every link intact');
  if (failed) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
