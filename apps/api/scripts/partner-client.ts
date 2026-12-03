/**
 * Partner API clients and keys (until there is an Admin screen).
 *
 *   npm run partner:client -w apps/api -- --name "Tata Power" --oem HONDA [--oem HYUNDAI] --new-key
 *   npm run partner:client -w apps/api -- --list
 *   npm run partner:client -w apps/api -- --revoke <key prefix>
 *
 * --new-key prints the key ONCE. Copy it into a password manager and share it only over a secure channel.
 */
import { prisma } from '../src/lib/db.js';
import { ensureApiClient, issueApiKey, revokeApiKey } from '../src/services/apiClients.js';

const args = process.argv.slice(2);
const val = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const all = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));

async function main() {
  if (args.includes('--list')) {
    const clients = await prisma.apiClient.findMany({ include: { keys: true, serviceUser: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
    const oems = new Map((await prisma.oem.findMany({ select: { id: true, code: true } })).map((o) => [o.id, o.code]));
    for (const c of clients) {
      console.log(`${c.name} (${c.publicId}) ${c.status} OEMs: ${c.allowedOemIds.map((id) => oems.get(id)).join(', ')} service user: ${c.serviceUser?.name ?? '-'}`);
      for (const k of c.keys) console.log(`  key bbp_${k.keyPrefix}_… ${k.revokedAt ? 'REVOKED' : 'active'} last used ${k.lastUsedAt?.toISOString() ?? 'never'}`);
    }
    return;
  }
  const revoke = val('--revoke');
  if (revoke) {
    await revokeApiKey(revoke);
    console.log(`Key bbp_${revoke}_… revoked.`);
    return;
  }
  const name = val('--name');
  const oemCodes = all('--oem');
  if (!name || oemCodes.length === 0) {
    console.error('Usage: --name "<client>" --oem <OEM code> [--oem …] [--new-key] | --list | --revoke <prefix>');
    process.exit(2);
  }
  const client = await ensureApiClient({ name, oemCodes });
  console.log(`Client ready: ${client.name} (${client.publicId})`);
  if (args.includes('--new-key')) {
    const k = await issueApiKey(client.id);
    console.log('\nAPI key (shown only now, store it safely):\n');
    console.log(`  ${k.key}\n`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
