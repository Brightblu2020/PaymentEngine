import type { ActorType, Prisma, Role } from '@prisma/client';
import { prisma } from './db.js';

export type AuditEntry = {
  actorId?: string | null;
  actorRole?: Role | null;
  /** Set for partner API calls (API_CLIENT); otherwise a DB trigger sets USER or SYSTEM. */
  actorType?: ActorType | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  ip?: string | null;
};

/** Insert-only audit trail. There is deliberately no update or delete helper. */
export async function audit(entry: AuditEntry): Promise<void> {
  await prisma.auditLog.create({ data: entry });
}
