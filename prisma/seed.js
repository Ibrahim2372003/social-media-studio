// Seed script: creates one demo user when SEED_USER_EMAIL and
// SEED_USER_PASSWORD are set. Usage: `npm run db:seed`.
// Set SEED_DEMO_DATA=1 to also create a campaign and a few posts, so a public
// demo does not start on an empty screen.
// Never commit real credentials; pass them through the environment.
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';

const email = process.env.SEED_USER_EMAIL?.trim().toLowerCase();
const password = process.env.SEED_USER_PASSWORD;
const withDemoData = process.env.SEED_DEMO_DATA === '1';

if (!email || !password) {
  console.log('SEED_USER_EMAIL and SEED_USER_PASSWORD not set; nothing to seed.');
  process.exit(0);
}

if (password.length < 8) {
  console.error('SEED_USER_PASSWORD must be at least 8 characters.');
  process.exit(1);
}

const prisma = new PrismaClient();

/** One campaign and four posts in different states. Safe to run twice. */
async function seedDemoContent(userId) {
  const campaigns = await prisma.campaign.count({ where: { userId } });
  if (campaigns > 0) {
    console.log('Demo content already exists; nothing to seed.');
    return;
  }

  const day = 24 * 60 * 60 * 1000;
  await prisma.campaign.create({
    data: {
      userId,
      name: 'إطلاق Social Media Studio',
      description: 'حملة الإطلاق: تعريف بالمشروع ومحتوى أسبوعي على LinkedIn و X.',
      goal: 'أول 100 مستخدم',
      posts: {
        create: [
          {
            userId,
            status: 'READY',
            targetPlatforms: ['LINKEDIN', 'X'],
            versions: {
              create: [
                {
                  number: 1,
                  source: 'USER',
                  content:
                    'بعد شهور من الشغل، Social Media Studio بقى جاهز للتجربة.\n\n' +
                    'بتكتب البوست مرة واحدة، تظبطه لكل منصة، تجدوله، وتتابع النشر من مكان واحد.\n\n' +
                    '#BuildInPublic #SideProject',
                },
              ],
            },
          },
          {
            userId,
            status: 'DRAFT',
            targetPlatforms: ['X'],
            versions: {
              create: [
                {
                  number: 1,
                  source: 'USER',
                  content: 'One draft, every platform, scheduled. #BuildInPublic',
                },
              ],
            },
          },
          {
            userId,
            status: 'PENDING_APPROVAL',
            targetPlatforms: ['INSTAGRAM', 'TELEGRAM'],
            approvalRequestedAt: new Date(),
            versions: {
              create: [
                {
                  number: 1,
                  source: 'USER',
                  content:
                    'كل بوست محتاج مراجعة قبل ما ينزل؟ ضيف خطوة موافقة بضغطة واحدة.\n\n' +
                    'اكتب، اطلب موافقة، وبعدها جدول أو انشر.',
                },
              ],
            },
          },
          {
            userId,
            status: 'SCHEDULED',
            targetPlatforms: ['LINKEDIN'],
            scheduledAt: new Date(Date.now() + 2 * day),
            versions: {
              create: [
                {
                  number: 1,
                  source: 'USER',
                  content:
                    'Writing in Arabic, English, or both at once: the assistant keeps the dialect you wrote in.',
                },
              ],
            },
          },
        ],
      },
    },
  });
  console.log('Seeded a demo campaign with 4 posts.');
}

try {
  let user = await prisma.user.findUnique({ where: { email } });
  if (user) {
    console.log(`User ${email} already exists; nothing to seed.`);
  } else {
    user = await prisma.user.create({
      data: { email, passwordHash: await argon2.hash(password), name: 'Demo User' },
    });
    console.log(`Seeded demo user ${email}.`);
  }
  if (withDemoData) await seedDemoContent(user.id);
} finally {
  await prisma.$disconnect();
}
