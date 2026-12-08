import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Sample content for the demo and guest views.
 *
 * A demo visitor gets a real account of their own (`isDemo`), seeded with
 * this content, and guest sessions read the one shared showcase account
 * (`isShowcase`). Both are ordinary user rows, so every query in the app
 * that is already scoped to `userId` keeps them isolated with no extra
 * code: a demo visitor can only ever reach their own rows, and a guest can
 * only ever read the showcase account's.
 */

const DAY = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY);
}

/**
 * Seeds two campaigns and a spread of posts in different states, plus two
 * published deliveries so the analytics and publishing screens have real
 * numbers instead of zeros. Idempotent per user: a user that already has
 * campaigns is left alone.
 */
export async function seedDemoContent(
  prisma: PrismaService,
  userId: string,
): Promise<{ seeded: boolean }> {
  const existing = await prisma.campaign.count({ where: { userId } });
  if (existing > 0) return { seeded: false };

  const launch = await prisma.campaign.create({
    data: {
      userId,
      name: 'إطلاق Social Media Studio',
      description: 'حملة الإطلاق: تعريف بالمشروع ومحتوى أسبوعي على LinkedIn و X.',
      goal: 'أول 100 مستخدم',
      createdAt: daysAgo(18),
    },
  });

  const buildInPublic = await prisma.campaign.create({
    data: {
      userId,
      name: 'Build in public — أسبوع ٤٩',
      description: 'بوستات قصيرة عن اللي اتعمل خلال الأسبوع، على X و LinkedIn.',
      goal: 'متابعين مهتمين بالبناء',
      createdAt: daysAgo(11),
    },
  });

  const launchPosts = [
    {
      status: 'READY' as const,
      platforms: ['LINKEDIN', 'X'] as const,
      created: daysAgo(6),
      content:
        'بعد شهور من الشغل، Social Media Studio بقى جاهز للتجربة.\n\n' +
        'بتكتب البوست مرة واحدة، تظبطه لكل منصة، تجدوله، وتتابع النشر من مكان واحد.\n\n' +
        '#BuildInPublic #SideProject',
    },
    {
      status: 'SCHEDULED' as const,
      platforms: ['LINKEDIN'] as const,
      created: daysAgo(4),
      scheduledAt: new Date(Date.now() + 2 * DAY),
      content:
        'Writing in Arabic, English, or both at once: the assistant keeps the dialect you wrote in.',
    },
    {
      status: 'PENDING_APPROVAL' as const,
      platforms: ['INSTAGRAM', 'TELEGRAM'] as const,
      created: daysAgo(2),
      approvalRequestedAt: daysAgo(1),
      content:
        'كل بوست محتاج مراجعة قبل ما ينزل؟ ضيف خطوة موافقة بضغطة واحدة.\n\n' +
        'اكتب، اطلب موافقة، وبعدها جدول أو انشر.',
    },
  ];

  for (const post of launchPosts) {
    await prisma.post.create({
      data: {
        userId,
        campaignId: launch.id,
        status: post.status,
        targetPlatforms: [...post.platforms],
        scheduledAt: post.scheduledAt ?? null,
        approvalRequestedAt: post.approvalRequestedAt ?? null,
        createdAt: post.created,
        updatedAt: post.created,
        versions: { create: [{ number: 1, source: 'USER', content: post.content }] },
      },
    });
  }

  // A post that already went out, so analytics has published numbers.
  const published = await prisma.post.create({
    data: {
      userId,
      campaignId: buildInPublic.id,
      status: 'APPROVED',
      targetPlatforms: ['X', 'LINKEDIN'],
      approvedAt: daysAgo(5),
      createdAt: daysAgo(6),
      updatedAt: daysAgo(5),
      versions: {
        create: [
          {
            number: 1,
            source: 'USER',
            content:
              'Week 49: wired per-destination deliveries, added retries with backoff, and shipped the approval step. Small pieces, all of them visible.',
          },
        ],
      },
    },
    include: { versions: true },
  });

  const version = published.versions[0];
  await prisma.delivery.createMany({
    data: [
      {
        postId: published.id,
        postVersionId: version.id,
        userId,
        platform: 'X',
        state: 'PUBLISHED',
        remoteId: 'demo-x-1001',
        idempotencyKey: `demo-${published.id}-x`,
        createdAt: daysAgo(5),
        updatedAt: daysAgo(5),
      },
      {
        postId: published.id,
        postVersionId: version.id,
        userId,
        platform: 'LINKEDIN',
        state: 'PUBLISHED',
        remoteId: 'demo-li-1002',
        idempotencyKey: `demo-${published.id}-linkedin`,
        createdAt: daysAgo(5),
        updatedAt: daysAgo(5),
      },
    ],
  });

  const remaining = [
    {
      status: 'DRAFT' as const,
      platforms: ['X'] as const,
      created: daysAgo(1),
      content: 'Draft: a short thread on why one draft should fit every platform.',
    },
    {
      status: 'READY' as const,
      platforms: ['TELEGRAM'] as const,
      created: daysAgo(3),
      content:
        'تحديث الأسبوع: الإرسال بقى لكل منصة لوحدها، ولو منصة وقعت الباقي بيكمل عادي.',
    },
    {
      status: 'ARCHIVED' as const,
      platforms: ['X'] as const,
      created: daysAgo(12),
      content: 'Throwback: the very first sketch of the dashboard. Kept for the record.',
    },
  ];

  for (const post of remaining) {
    await prisma.post.create({
      data: {
        userId,
        campaignId: buildInPublic.id,
        status: post.status,
        targetPlatforms: [...post.platforms],
        createdAt: post.created,
        updatedAt: post.created,
        versions: { create: [{ number: 1, source: 'USER', content: post.content }] },
      },
    });
  }

  return { seeded: true };
}
