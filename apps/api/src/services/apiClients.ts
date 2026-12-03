import { prisma } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { newApiKey } from '../partner/keys.js';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 40) || 'client';

/**
 * Creates the partner API client for the given OEM codes (or returns the existing one with that name), with its
 * non-login service user ("<name> API", OPERATIONS role, access to those OEMs only). Every write is audited.
 */
export async function ensureApiClient(input: { name: string; oemCodes: string[]; scopes?: string[] }) {
  const oems = await prisma.oem.findMany({ where: { code: { in: input.oemCodes.map((c) => c.toUpperCase()) } }, select: { id: true, code: true } });
  if (oems.length !== input.oemCodes.length) throw new HttpError(422, 'UNKNOWN_OEM', `Unknown OEM code(s): ${input.oemCodes.join(', ')}`);
  const oemIds = oems.map((o) => o.id);
  const scopes = input.scopes ?? ['bookings:write', 'cases:write'];

  return prisma.$transaction(async (tx) => {
    let client = await tx.apiClient.findFirst({ where: { name: input.name } });
    if (!client) {
      client = await tx.apiClient.create({ data: { name: input.name, allowedOemIds: oemIds, scopes } });
      await tx.auditLog.create({ data: { action: 'API_CLIENT_CREATED', entityType: 'api_client', entityId: client.id, after: { name: client.name, oems: oems.map((o) => o.code), scopes } } });
    }
    if (!client.serviceUserId) {
      const user = await tx.user.create({
        data: { email: `api.${slug(input.name)}@service.brightblu.invalid`, name: `${input.name} API`, role: 'OPERATIONS', orgType: 'BRIGHTBLU', isService: true, passwordHash: null },
      });
      await tx.userOemAccess.createMany({ data: client.allowedOemIds.map((oemId) => ({ userId: user.id, oemId })) });
      client = await tx.apiClient.update({ where: { id: client.id }, data: { serviceUserId: user.id } });
      await tx.auditLog.create({ data: { action: 'API_SERVICE_USER_CREATED', entityType: 'user', entityId: user.id, after: { apiClientId: client.id, email: user.email, name: user.name } } });
    }
    return client;
  });
}

/** A new key for the client. The plain key is returned once and never stored. */
export async function issueApiKey(apiClientId: string, expiresAt?: Date | null) {
  const k = newApiKey();
  const row = await prisma.apiKey.create({ data: { apiClientId, keyPrefix: k.prefix, keyHash: k.hash, expiresAt: expiresAt ?? null } });
  await audit({ action: 'API_KEY_ISSUED', entityType: 'api_client', entityId: apiClientId, after: { keyPrefix: k.prefix, expiresAt: row.expiresAt?.toISOString() ?? null } });
  return { key: k.key, prefix: k.prefix };
}

export async function revokeApiKey(prefix: string) {
  const row = await prisma.apiKey.findUnique({ where: { keyPrefix: prefix } });
  if (!row) throw new HttpError(404, 'NOT_FOUND', `No key with prefix ${prefix}`);
  if (row.revokedAt) return row;
  const updated = await prisma.apiKey.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  await audit({ action: 'API_KEY_REVOKED', entityType: 'api_client', entityId: row.apiClientId, before: { keyPrefix: prefix }, after: { revokedAt: updated.revokedAt!.toISOString() } });
  return updated;
}
