// Seed script: creates one demo user when SEED_USER_EMAIL and
// SEED_USER_PASSWORD are set. Usage: `npm run db:seed`.
// Never commit real credentials; pass them through the environment.
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';

const email = process.env.SEED_USER_EMAIL?.trim().toLowerCase();
const password = process.env.SEED_USER_PASSWORD;

if (!email || !password) {
  console.log('SEED_USER_EMAIL and SEED_USER_PASSWORD not set; nothing to seed.');
  process.exit(0);
}

if (password.length < 8) {
  console.error('SEED_USER_PASSWORD must be at least 8 characters.');
  process.exit(1);
}

const prisma = new PrismaClient();

try {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`User ${email} already exists; nothing to seed.`);
  } else {
    await prisma.user.create({
      data: { email, passwordHash: await argon2.hash(password), name: 'Demo User' },
    });
    console.log(`Seeded demo user ${email}.`);
  }
} finally {
  await prisma.$disconnect();
}
