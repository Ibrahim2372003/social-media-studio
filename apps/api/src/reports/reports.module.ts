import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Module,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Platform } from '@prisma/client';
import { AuthModule } from '../auth/auth.module.js';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelegramPublisher } from '../publishing/telegram.publisher.js';

/** Everything the weekly summary reports, already counted. */
export interface WeeklyCounts {
  /** Inclusive start of the window, seven days back at UTC midnight. */
  since: Date;
  /** Exclusive end of the window (usually "now"). */
  until: Date;
  postsWritten: number;
  /** Published deliveries in the window, per platform. */
  published: { platform: Platform; count: number }[];
  failed: number;
  /** Posts scheduled for a time after `until`. */
  scheduledAhead: number;
  pendingApproval: number;
  /** Days in the window that had at least one published delivery. */
  activeDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function day(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Start of the seven-day window ending at `now`, as a UTC midnight boundary. */
export function weekStart(now: Date): Date {
  const start = new Date(now.getTime() - 7 * DAY_MS);
  start.setUTCHours(0, 0, 0, 0);
  return start;
}

/**
 * The message the bot sends. Plain text on purpose: Telegram is called without
 * `parse_mode`, so nothing here is interpreted as markup and user content needs
 * no escaping. Kept far inside the 4096-character limit.
 */
export function buildWeeklySummary(counts: WeeklyCounts): string {
  const lines: string[] = [];
  lines.push(`Weekly summary: ${day(counts.since)} - ${day(counts.until)}`);
  lines.push('');
  lines.push(`Posts written: ${counts.postsWritten}`);

  const published = counts.published.filter((p) => p.count > 0);
  const publishedTotal = published.reduce((sum, p) => sum + p.count, 0);
  if (publishedTotal === 0) {
    lines.push('Published: nothing went out this week.');
  } else {
    const byPlatform = published.map((p) => `${p.platform.toLowerCase()} ${p.count}`).join(', ');
    lines.push(`Published: ${plural(publishedTotal, 'post')} (${byPlatform})`);
  }
  if (counts.failed > 0) {
    lines.push(`Failed deliveries: ${counts.failed} - open the dashboard to retry.`);
  }
  if (counts.pendingApproval > 0) {
    lines.push(`Waiting for approval: ${counts.pendingApproval}`);
  }
  lines.push(
    counts.scheduledAhead === 0
      ? 'Scheduled ahead: nothing yet.'
      : `Scheduled ahead: ${plural(counts.scheduledAhead, 'post')}.`,
  );

  lines.push('');
  if (publishedTotal === 0 && counts.postsWritten === 0) {
    lines.push('Quiet week. A single draft is enough to restart the habit.');
  } else if (counts.activeDays >= 5) {
    lines.push(
      `Published on ${counts.activeDays} of the last 7 days. That is a streak worth keeping.`,
    );
  } else if (counts.activeDays > 0) {
    lines.push(`Published on ${counts.activeDays} of the last 7 days.`);
  } else {
    lines.push('Nothing published this week yet.');
  }
  return lines.join('\n');
}

export interface WeeklyReport {
  /** The exact text that was (or would be) sent. */
  text: string;
  /** True only when Telegram accepted the message. */
  sent: boolean;
  /** Why it did not go out, in plain words. */
  message?: string;
}

/**
 * Builds the weekly summary from the user's own rows and sends it to their
 * Telegram chat through the bot that already publishes posts. No new service,
 * no paid API, no extra configuration beyond the two Telegram variables.
 */
@Injectable()
export class ReportsService {
  private readonly telegram: TelegramPublisher;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.telegram = new TelegramPublisher(config);
  }

  async counts(userId: string, now: Date = new Date()): Promise<WeeklyCounts> {
    const since = weekStart(now);
    const [postsWritten, publishedRows, failed, scheduledAhead, pendingApproval, publishedAt] =
      await this.prisma.$transaction([
        this.prisma.post.count({ where: { userId, createdAt: { gte: since, lt: now } } }),
        this.prisma.delivery.groupBy({
          by: ['platform'],
          where: { userId, state: 'PUBLISHED', updatedAt: { gte: since, lt: now } },
          _count: { _all: true },
        }),
        this.prisma.delivery.count({
          where: {
            userId,
            state: { in: ['FAILED', 'RECONCILIATION_REQUIRED'] },
            updatedAt: { gte: since, lt: now },
          },
        }),
        this.prisma.post.count({
          where: { userId, status: 'SCHEDULED', scheduledAt: { gt: now } },
        }),
        this.prisma.post.count({ where: { userId, status: 'PENDING_APPROVAL' } }),
        this.prisma.delivery.findMany({
          where: { userId, state: 'PUBLISHED', updatedAt: { gte: since, lt: now } },
          select: { updatedAt: true },
        }),
      ]);

    const published: { platform: Platform; count: number }[] = publishedRows.map((row) => ({
      platform: row.platform,
      count: row._count._all,
    }));
    const days = new Set(
      publishedAt.map((d) =>
        new Date(Math.floor(d.updatedAt.getTime() / DAY_MS) * DAY_MS).toISOString(),
      ),
    );

    return {
      since,
      until: now,
      postsWritten,
      published,
      failed,
      scheduledAhead,
      pendingApproval,
      activeDays: days.size,
    };
  }

  /** The text only, for the dashboard preview. */
  async preview(userId: string): Promise<string> {
    return buildWeeklySummary(await this.counts(userId));
  }

  /**
   * Sends the summary now. The Telegram adapter classifies the outcome
   * honestly; a non-PUBLISHED result is reported, never retried silently,
   * because the user is looking at the button when they press it.
   */
  async sendWeekly(userId: string, now: Date = new Date()): Promise<WeeklyReport> {
    const text = buildWeeklySummary(await this.counts(userId, now));
    const outcome = await this.telegram.publish({
      content: text,
      // One key per user per week: pressing the button twice in the same week
      // reuses the key, so a repeat cannot create a second summary message.
      idempotencyKey: `weekly:${userId}:${weekStart(now).toISOString()}`,
    });
    if (outcome.kind === 'PUBLISHED') return { text, sent: true };
    const message =
      outcome.kind === 'PERMANENT_ERROR' && outcome.errorCode === 'NOT_CONFIGURED'
        ? 'Telegram is not set up yet: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.'
        : outcome.message;
    return { text, sent: false, message };
  }
}

@ApiTags('reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** The weekly summary as text, without sending it. */
  @Get('weekly')
  async weekly(@CurrentUser() user: AuthenticatedUser): Promise<{ text: string }> {
    return { text: await this.reports.preview(user.id) };
  }

  /** Sends the weekly summary to the user's Telegram chat. */
  @Post('weekly')
  @HttpCode(HttpStatus.OK)
  weeklySend(@CurrentUser() user: AuthenticatedUser): Promise<WeeklyReport> {
    return this.reports.sendWeekly(user.id);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
