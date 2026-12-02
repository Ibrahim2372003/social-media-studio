import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeliveryState, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { decideNextState } from './delivery-rules.js';
import { DeliveryView, deliveryView } from './dto.js';
import { PublisherRegistry, PublishOutcome, SOCIAL_PUBLISHERS } from './publisher.js';

const withAttemptCount = { _count: { select: { attempts: true } } } as const;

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

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SOCIAL_PUBLISHERS) private readonly publishers: PublisherRegistry,
    config: ConfigService,
  ) {
    this.maxAttempts = config.get<number>('PUBLISH_MAX_ATTEMPTS') ?? 5;
    this.leaseSeconds = config.get<number>('WORKER_LEASE_SECONDS') ?? 120;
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
      include: { postVersion: true },
    });

    let outcome: PublishOutcome;
    const startedAt = new Date();
    try {
      const publisher = this.publishers.forPlatform(delivery.platform);
      outcome = await publisher.publish({
        content: delivery.postVersion.content,
        idempotencyKey: delivery.idempotencyKey,
      });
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
      },
      include: withAttemptCount,
    });
    this.logger.log(
      `delivery ${delivery.id} (${delivery.platform}) attempt ${attemptNumber}: ${decision.outcome} -> ${decision.state}`,
    );
    return deliveryView(updated);
  }
}
