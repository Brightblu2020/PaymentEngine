/**
 * Dev only: creates booking HND-2026-0001 with Survey and Installation Kit both paid
 * (kit = INITIATE_INSTALLATION), so the mobile lookup returns READY. Does nothing if the booking
 * already exists. Needs at least one active dealer (run the main seed first). Other data is not touched.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const HONDA = '00000000-0000-4000-8000-000000000001';
const BOOKING_ID = 'HND-2026-0001';
const DAY = 24 * 60 * 60 * 1000;

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (process.env.NODE_ENV === 'production') throw new Error(`Refusing to seed ${db} in production`);

  if (await prisma.booking.findFirst({ where: { oemBookingId: BOOKING_ID } })) {
    console.log(`${BOOKING_ID} already exists, nothing to do.`);
    return;
  }
  const dealer =
    (await prisma.dealer.findFirst({ where: { oemId: HONDA, dealerCode: 'HND-BLR-01' } })) ?? (await prisma.dealer.findFirst({ where: { oemId: HONDA, active: true }, orderBy: { name: 'asc' } }));
  if (!dealer) throw new Error('No active dealer. Run npm run db:seed first.');

  const rows = await prisma.setting.findMany({ where: { key: { in: ['survey_amount_paise', 'kit_amount_paise'] } } });
  const amount = (k: string, fallback: bigint) => {
    const v = rows.find((r) => r.key === k)?.value;
    return typeof v === 'number' ? BigInt(v) : fallback;
  };
  const surveyPaidAt = new Date(Date.now() - 5 * DAY);
  const kitPaidAt = new Date(Date.now() - 1 * DAY);

  await prisma.$transaction(async (tx) => {
    const created = await tx.booking.create({
      data: {
        oemBookingId: BOOKING_ID,
        oemId: HONDA,
        customerName: 'Commissioning Test Customer',
        address: '12, MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        carModel: 'Honda Elevate EV',
        dealerId: dealer.id,
        chargerSkuId: (await tx.oemChargerSku.findFirstOrThrow({ where: { oemId: HONDA, active: true } })).chargerSkuId,
        remarks: '[seed] Mobile commissioning test booking',
        stages: {
          create: [
            { stage: 'SURVEY', status: 'INITIATE_SURVEY', amountPaise: amount('survey_amount_paise', 177_000n), unlockedAt: surveyPaidAt, paidAt: surveyPaidAt },
            { stage: 'INSTALLATION_KIT', status: 'INITIATE_INSTALLATION', amountPaise: amount('kit_amount_paise', 5_723_000n), unlockedAt: surveyPaidAt, paidAt: kitPaidAt },
          ],
        },
      },
    });
    await tx.auditLog.create({
      data: { action: 'DEV_SEED_BOOKING', entityType: 'booking', entityId: created.id, after: { oemBookingId: BOOKING_ID, publicId: created.publicId, dealerId: dealer.id, note: 'seed-commissioning.ts' } },
    });
  });
  console.log(`Created ${BOOKING_ID} (dealer ${dealer.name}) with kit INITIATE_INSTALLATION.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
