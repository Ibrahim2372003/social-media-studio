import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CRASH_RECOVERY_MESSAGE } from '../worker/worker-rules.js';
import { assertPublishable } from '../posts/post-rules.js';
import { DeliveryExecutor } from './delivery-executor.service.js';

const BATCH = 200;

export interface DatabaseSweepReport {
  scheduledDeliveries: number;
  recovered: number;
}

/**
 * The part of the worker's sweep that only needs PostgreSQL: turning due
 * scheduled posts into deliveries and recovering attempts whose lease
 * expired. It carries no queue, so the API can run it too, on deployments
 * that have no Redis and no worker process (see InlineSchedulerService).
 *
 * Every step is idempotent, so running it twice, or from two processes, is
 * harmless: the delivery key is derived from the post version and the lease
 * recovery claims each row with one atomic update.
 */
@Injectable()
export class DeliverySweepService {
  private readonly logger = new Logger(DeliverySweepService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: DeliveryExecutor,
  ) {}

  async sweepDatabase(now: Date = new Date()): Promise<DatabaseSweepReport> {
    const scheduledDeliveries = await this.createDueScheduledDeliveries(now);
    const recovered = await this.recoverExpiredLeases(now);
    return { scheduledDeliveries, recovered };
  }

  /**
   * Turns SCHEDULED posts whose time has come into PENDING deliveries for
   * the post's CURRENT version. Creating them at due time (not when the post
   * is scheduled) means an edit or an unschedule before then never leaves a
   * stale delivery behind. The delivery key is derived from the version, so
   * two sweepers racing here create each delivery once.
   */
  async createDueScheduledDeliveries(now: Date): Promise<number> {
    const posts = await this.prisma.post.findMany({
      where: { status: 'SCHEDULED', scheduledAt: { lte: now } },
      orderBy: { scheduledAt: 'asc' },
      take: 50,
      include: { versions: { orderBy: { number: 'desc' }, take: 1 } },
    });
    let created = 0;
    for (const post of posts) {
      const version = post.versions[0];
      if (!version) continue;
      const existing = await this.prisma.delivery.findMany({
        where: { postVersionId: version.id },
        select: { platform: true },
      });
      const have = new Set(existing.map((d) => d.platform));
      const missing = post.targetPlatforms.filter((platform) => !have.has(platform));
      if (missing.length === 0) continue;
      try {
        assertPublishable('READY', version.content, post.targetPlatforms, null);
      } catch (error) {
        this.logger.warn(
          `scheduled post ${post.id} is no longer publishable: ${error instanceof Error ? error.message : error}`,
        );
        continue;
      }
      for (const platform of missing) {
        try {
          await this.prisma.delivery.create({
            data: {
              userId: post.userId,
              postId: post.id,
              postVersionId: version.id,
              platform,
              idempotencyKey: `scheduled-${version.id}:${platform}`,
              nextRetryAt: post.scheduledAt,
            },
          });
          created += 1;
        } catch (error) {
          const duplicate =
            error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
          if (!duplicate) throw error;
        }
      }
    }
    return created;
  }

  /**
   * An IN_PROGRESS delivery whose lease expired belongs to a process that
   * died mid-attempt. We cannot know whether the platform stored the post,
   * so the attempt is recorded as AMBIGUOUS and the delivery goes back to
   * RETRY_WAITING: the retry resends the SAME platform idempotency key, which
   * the platform deduplicates. Nothing is published blindly.
   */
  async recoverExpiredLeases(now: Date): Promise<number> {
    const staleBefore = new Date(now.getTime() - this.executor.leaseSeconds * 1000);
    const stuck = await this.prisma.delivery.findMany({
      where: {
        state: 'IN_PROGRESS',
        OR: [
          { leaseExpiresAt: { lt: now } },
          // Rows from before leases existed: fall back to the last update.
          { leaseExpiresAt: null, updatedAt: { lt: staleBefore } },
        ],
      },
      take: BATCH,
    });
    let recovered = 0;
    for (const delivery of stuck) {
      // Claim the delivery atomically before touching its attempts: only the
      // sweeper that extends the expired lease may recover it. A concurrent
      // sweep matches nothing here once the lease is pushed into the future,
      // so the same stuck delivery can never be recovered twice.
      const claimLease = new Date(now.getTime() + this.executor.leaseSeconds * 1000);
      const claim = await this.prisma.delivery.updateMany({
        where: {
          id: delivery.id,
          state: 'IN_PROGRESS',
          OR: [
            { leaseExpiresAt: { lt: now } },
            { leaseExpiresAt: null, updatedAt: { lt: staleBefore } },
          ],
        },
        data: { leaseExpiresAt: claimLease },
      });
      if (claim.count === 0) continue;
      const attempts = await this.prisma.publishAttempt.count({
        where: { deliveryId: delivery.id },
      });
      if (attempts >= this.executor.maxAttempts) {
        await this.prisma.delivery.updateMany({
          where: { id: delivery.id, state: 'IN_PROGRESS' },
          data: { state: 'FAILED', leaseExpiresAt: null, lastError: CRASH_RECOVERY_MESSAGE },
        });
        recovered += 1;
        continue;
      }
      try {
        // The attempt row first: its unique (deliveryId, number) makes this
        // the tiebreaker if the original process finished in the meantime.
        await this.prisma.publishAttempt.create({
          data: {
            deliveryId: delivery.id,
            number: attempts + 1,
            outcome: 'AMBIGUOUS',
            errorSummary: CRASH_RECOVERY_MESSAGE,
            startedAt: delivery.updatedAt,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          continue;
        throw error;
      }
      const result = await this.prisma.delivery.updateMany({
        where: { id: delivery.id, state: 'IN_PROGRESS' },
        data: {
          state: 'RETRY_WAITING',
          nextRetryAt: now,
          leaseExpiresAt: null,
          lastError: CRASH_RECOVERY_MESSAGE,
        },
      });
      if (result.count === 1) {
        recovered += 1;
        this.logger.warn(`recovered delivery ${delivery.id} after an expired lease`);
      }
    }
    return recovered;
  }
}
