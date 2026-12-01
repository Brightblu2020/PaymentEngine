/**
 * npm run skus:import-firestore -w apps/api -- --file <export.json> [--apply]
 *
 * Imports charger SKUs from a `charger_master_data` JSON export (Firestore format): an array of
 * documents, each with "id" (the document ID) plus modelName, modelCode, chargerType,
 * warrantyPeriodInDays, connectorStandardN/connectorTypeN and warrantyDetails.
 * Dry run by default; --apply writes. Firestore itself is never contacted.
 */
import { readFile } from 'node:fs/promises';
import { prisma } from '../src/lib/db.js';
import { importChargerSkus, parseExport } from '../src/services/chargerSkuImport.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const fileIdx = args.indexOf('--file');
const file = fileIdx >= 0 ? args[fileIdx + 1] : undefined;

async function main() {
  if (!file) {
    console.error('Usage: npm run skus:import-firestore -w apps/api -- --file <charger_master_data.json> [--apply]');
    process.exit(2);
  }
  const docs = parseExport(JSON.parse(await readFile(file, 'utf8')));
  const r = await importChargerSkus(docs, { apply });
  const list = (title: string, rows: string[]) => rows.length && console.log(`\n${title}\n${rows.map((x) => `  - ${x}`).join('\n')}`);
  console.log(`${apply ? 'APPLIED' : 'DRY RUN (nothing written; add --apply to write)'}: ${docs.length} document(s) in ${file}`);
  list(apply ? 'Added' : 'Would add', r.add.map((x) => `${x.skuCode} (doc ${x.docId})`));
  list(apply ? 'Updated' : 'Would update', r.update.map((x) => `${x.skuCode} (doc ${x.docId}): ${x.fields.join(', ')}`));
  list('Unchanged', r.unchanged.map((x) => `${x.skuCode} (doc ${x.docId})`));
  list('Skipped', r.skipped.map((x) => `doc ${x.docId}: ${x.reason}`));
  list('Warnings', r.warnings.map((x) => `doc ${x.docId}: ${x.message}`));
  console.log(`\nPlaceholder ${'JOLT-LITE'}: ${r.placeholder}`);
  console.log(`Counts: add ${r.add.length}, update ${r.update.length}, unchanged ${r.unchanged.length}, skipped ${r.skipped.length}, warnings ${r.warnings.length}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
