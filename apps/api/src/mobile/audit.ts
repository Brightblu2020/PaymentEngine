import type { Prisma, PrismaClient } from '@prisma/client';
import type { Request } from 'express';
import { prisma } from '../lib/db.js';

type Db = PrismaClient | Prisma.TransactionClient;

export type MobileAuditEntry = {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Record<string, unknown>;
};

/**
 * Audit row for a write made from the mobile app. There is no user, so actor_id and actor_role are
 * null and the device/engineer go into `after.actor`. Pass the transaction client when inside one.
 */
export async function mobileAudit(req: Request, entry: MobileAuditEntry, db: Db = prisma): Promise<void> {
  const m = req.mobile;
  if (!m) throw new Error('mobileAudit needs mobileAppAuth to run first');
  const actor = { type: 'mobile', deviceId: m.deviceId, engineerName: m.engineerName, engineerMobile: m.engineerMobile, appVersion: m.appVersion };
  await db.auditLog.create({
    data: {
      actorId: null,
      actorRole: null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: entry.before,
      after: { ...(entry.after ?? {}), actor } as Prisma.InputJsonObject,
      ip: req.ip ?? null,
    },
  });
}
