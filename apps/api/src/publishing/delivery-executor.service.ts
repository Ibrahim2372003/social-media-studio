import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeliveryState, Platform, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CredentialsService } from '../credentials/credentials.service.js';
import { decideNextState, sharedQuotaExceeded } from './delivery-rules.js';
import { DeliveryView, deliveryView } from './dto.js';
import {
  PublisherRegistry,
  PublishMedia,
  PublishOutcome,
  SOCIAL_PUBLISHERS,
  type PublishTarget,
} from './publisher.js';

const withAttemptCount = { _count: { select: { attempts: true } } } as const;

/** The post's files in the shape every adapter takes. */
function publishMedia(
  media: readonly { kind: string; url: string; contentType: string; filename: string }[],
): PublishMedia[] {
  return media.map((item) => ({
    kind: item.kind === 'VIDEO' ? 'VIDEO' : 'IMAGE',
    url: item.url,
    contentType: item.contentType,
    filename: item.filename,
  }));
}

/**
 * Platforms that post through a shared project account when the user has not
 * connected their own. Those are the ones the per-user daily cap protects.
 */
const SHARED_DESTINATION_PLATFORMS: Platform[] = ['TELEGRAM', 'FACEBOOK'];

/**
 * Runs publication attempts. Shared by the API (immediate publish, manual
 * retry and reconcile) and the worker (scheduled posts, delayed retries,
 * crash recovery), so both follow exactly the same state rules.
 *
 * Every attempt starts with `claim`, one atomic UPDATE. Whoever wins the
 * claim owns the attempt; a duplicate job, a second worker or a manual retry
 * racing a queued job all lose and do nothing.
 */
@Injectable()
export class DeliveryExecutor {
  private readonly logger = new Logger(DeliveryExecutor.name);
  readonly maxAttempts: number;
  readonly leaseSeconds: number;
  /** Posts one account may send through a shared account in 24h. 0 disables it. */
  readonly sharedDailyCap: number;
  private readonly sharedFooter: string;
  /** Logins the cap never applies to: the owner's own account. */
  private readonly sharedExemptEmails: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SOCIAL_PUBLISHERS) private readonly publishers: PublisherRegistry,
    private readonly credentials: CredentialsService,
    config: ConfigService,
  ) {
    this.maxAttempts = config.get<number>('PUBLISH_MAX_ATTEMPTS') ?? 5;
    this.leaseSeconds = config.get<number>('WORKER_LEASE_SECONDS') ?? 120;
    this.sharedDailyCap = config.get<number>('SHARED_PUBLISH_DAILY_CAP') ?? 3;
    this.sharedFooter = (config.get<string>('SHARED_PUBLISH_FOOTER') ?? '').trim();
    this.sharedExemptEmails = new Set(
      (config.get<string>('SHARED_PUBLISH_EXEMPT_EMAILS') ?? '')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  /**
   * Atomically moves a delivery from one of `from` to IN_PROGRESS and takes
   * a lease. With `respectSchedule` the claim also fails while `nextRetryAt`
   * is in the future, so a job that fires early never publishes early.
   * Returns true only for the single winner.
   */
  async claim(
    deliveryId: string,
    from: readonly DeliveryState[],
    options: { respectSchedule: boolean; now?: Date } = { respectSchedule: false },
  ): Promise<boolean> {
    const now = options.now ?? new Date();
    const where: Prisma.DeliveryWhereInput = { id: deliveryId, state: { in: [...from] } };
    if (options.respectSchedule) {
      where.OR = [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }];
    }
    const result = await this.prisma.delivery.updateMany({
      where,
      data: {
        state: 'IN_PROGRESS',
        leaseExpiresAt: new Date(now.getTime() + this.leaseSeconds * 1000),
      },
    });
    return result.count === 1;
  }

  /** Claim, then run the next attempt. Returns null when the claim was lost. */
  async claimAndRun(
    deliveryId: string,
    from: readonly DeliveryState[],
    options: { respectSchedule: boolean },
  ): Promise<DeliveryView | null> {
    if (!(await this.claim(deliveryId, from, options))) return null;
    const attempts = await this.prisma.publishAttempt.count({ where: { deliveryId } });
    return this.runClaimed(deliveryId, attempts + 1);
  }

  /**
   * Runs one attempt for a delivery this caller has already claimed: calls
   * the platform, then persists the attempt and the resulting state. A crash
   * before the final write leaves the delivery IN_PROGRESS with an expiring
   * lease, which the worker's recovery sweep picks up.
   */
  async runClaimed(deliveryId: string, attemptNumber: number): Promise<DeliveryView> {
    const delivery = await this.prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      include: {
        postVersion: true,
        post: { include: { media: { orderBy: { createdAt: 'asc' } } } },
        user: { select: { email: true } },
      },
    });

    const target = await this.resolveTarget(delivery.platform, delivery.userId);
    const usesSharedAccount =
      SHARED_DESTINATION_PLATFORMS.includes(delivery.platform) && target === null;
    let publishedOnShared = false;
    let outcome: PublishOutcome;
    const startedAt = new Date();
    try {
      if (
        usesSharedAccount &&
        (await this.sharedQuotaReached(delivery.userId, delivery.user.email))
      ) {
        outcome = {
          kind: 'PERMANENT_ERROR',
          message: `This account reached its daily limit of ${this.sharedDailyCap} posts on the shared project account. Connect your own account to keep publishing.`,
          httpStatus: 0,
          errorCode: 'SHARED_QUOTA_REACHED',
        };
      } else {
        const publisher = this.publishers.forPlatform(delivery.platform);
        const content =
          usesSharedAccount && this.sharedFooter
            ? `${delivery.postVersion.content}\n\n${this.sharedFooter}`
            : delivery.postVersion.content;
        outcome = await publisher.publish({
          content,
          idempotencyKey: delivery.idempotencyKey,
          ...(delivery.post.media.length > 0 ? { media: publishMedia(delivery.post.media) } : {}),
          ...(target ? { target } : {}),
        });
        publishedOnShared = usesSharedAccount && outcome.kind === 'PUBLISHED';
      }
    } catch (error) {
      // A misbehaving adapter is a transient error, never a crash.
      const message = error instanceof Error ? error.message : String(error);
      outcome = {
        kind: 'TRANSIENT_ERROR',
        message: `Publisher error: ${message}`,
        httpStatus: null,
      };
    }
    const decision = decideNextState(outcome, attemptNumber, this.maxAttempts);

    await this.prisma.publishAttempt.create({
      data: {
        deliveryId,
        number: attemptNumber,
        outcome: decision.outcome,
        httpStatus: outcome.httpStatus,
        errorCode: outcome.kind === 'PERMANENT_ERROR' ? (outcome.errorCode ?? null) : null,
        errorSummary: decision.lastError,
        retryAfterSeconds: outcome.kind === 'RATE_LIMITED' ? outcome.retryAfterSeconds : null,
        startedAt,
      },
    });
    const updated = await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: {
        state: decision.state,
        lastError: decision.lastError,
        nextRetryAt: decision.nextRetryAt,
        leaseExpiresAt: null,
        remoteId: outcome.kind === 'PUBLISHED' ? outcome.remoteId : delivery.remoteId,
        usedSharedCredentials: delivery.usedSharedCredentials || publishedOnShared,
      },
      include: withAttemptCount,
    });
    this.logger.log(
      `delivery ${delivery.id} (${delivery.platform}) attempt ${attemptNumber}: ${decision.outcome} -> ${decision.state}`,
    );
    return deliveryView(updated);
  }

  /**
   * The user's own credentials for a platform, when they connected any. A
   * lookup failure falls back to the shared account instead of failing the
   * delivery.
   */
  private async resolveTarget(platform: Platform, userId: string): Promise<PublishTarget | null> {
    if (platform !== 'TELEGRAM' && platform !== 'LINKEDIN' && platform !== 'FACEBOOK') return null;
    try {
      if (platform === 'TELEGRAM') return await this.credentials.resolveTelegramTarget(userId);
      return platform === 'LINKEDIN'
        ? await this.credentials.resolveLinkedInTarget(userId)
        : await this.credentials.resolveFacebookTarget(userId);
    } catch (error) {
      this.logger.warn(
        `could not resolve ${platform} credentials for user ${userId}: ${String(error)}`,
      );
      return null;
    }
  }

  /** Whether this account used up its shared-account allowance today. */
  private async sharedQuotaReached(userId: string, email: string): Promise<boolean> {
    if (this.sharedDailyCap <= 0) return false;
    // The owner's own login is never capped (docs/credentials.md).
    if (this.sharedExemptEmails.has(email.toLowerCase())) return false;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const used = await this.prisma.delivery.count({
      where: {
        userId,
        platform: { in: [...SHARED_DESTINATION_PLATFORMS] },
        usedSharedCredentials: true,
        createdAt: { gte: since },
      },
    });
    return sharedQuotaExceeded(used, this.sharedDailyCap);
  }
}
