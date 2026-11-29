// Enables LOGIN for bb_app and sets its password from APP_DB_PASSWORD. Run with the owner connection.
import { PrismaClient } from '@prisma/client';

const pw = process.env.APP_DB_PASSWORD;
if (!pw || pw.length < 12) {
  console.error('APP_DB_PASSWORD must be set in .env (12+ characters).');
  process.exit(1);
}
const prisma = new PrismaClient();
const literal = `'${pw.replace(/'/g, "''")}'`;
try {
  await prisma.$executeRawUnsafe(`ALTER ROLE bb_app WITH LOGIN PASSWORD ${literal}`);
  console.log('bb_app can log in now. Point DATABASE_URL at bb_app and MIGRATION_DATABASE_URL at the owner.');
} finally {
  await prisma.$disconnect();
}
