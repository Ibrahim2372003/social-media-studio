import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Delivery, Platform, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertPublishable } from '../posts/post-rules.js';
import { ACTIVE_STATES, decideNextState, RETRYABLE_STATES } from './delivery-rules.js';
import { DeliveryDetailView, DeliveryView, PublishResultView, deliveryView } from './dto.js';
import { PublisherRegistry, PublishOutcome, SOCIAL_PUBLISHERS } from './publisher.js';

const latestVersion = { versions: { orderBy: { number: 'desc' }, take: 1 } } as const;
const withAttemptCount = { _count: { select: { attempts: true } } } as const;

/** How long the loser of an idempotency race waits for the winner's response. */
const RACE_WAIT_MS = 10_000;
const RACE_POLL_MS = 200;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Publishing engine (Phase 5). Turns one pinned post version into one
 * Delivery per target platform, calls the platform's SocialPublisher and
 * persists every state change and attempt. All queries are scoped to the
 * token's user. Nothing here logs post content.
 */
@Injectable()
export class PublishingService {
  private readonly logger = new Logger(PublishingService.name);
  private readonly maxAttempts: number;
  private readonly idempotencyTtlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SOCIAL_PUBLISHERS) private readonly publishers: PublisherRegistry,
    config: ConfigService,
  ) {
    this.maxAttempts = config.get<number>('PUBLISH_MAX_ATTEMPTS') ?? 5;
    this.idempotencyTtlHours = config.get<number>('IDEMPOTENCY_TTL_HOURS') ?? 24;
  }

  /**
   * Publishes the current version of a post to every target platform that
   * does not already have a successful delivery for it.
   *
   * Idempotency: the client sends an Idempotency-Key; the first request
   * stores (userId, key) with a hash of post + version + platforms. A replay
   * with the same payload returns the stored response, a replay with a
   * different payload gets 409, and a concurrent duplicate waits for the
   * winner instead of publishing twice.
   */
  async publish(userId: string, postId: string, key: string): Promise<PublishResultView> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, userId },
      include: latestVersion,
    });
    if (!post) throw new NotFoundException('Post not found.');
    const current = post.versions[0];
    if (!current) throw new ConflictException('The post has no version to publish.');
    const hash = this.requestHash(post.id, current.id, post.targetPlatforms);

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
    });
    if (existing && existing.expiresAt.getTime() > Date.now()) {
      if (existing.requestHash !== hash) {
        throw new ConflictException(
          'This Idempotency-Key was already used with a different request. Use a new key.',
        );
      }
      if (existing.response) return existing.response as unknown as PublishResultView;
      return this.waitForStoredResponse(existing.id);
    }
    if (existing) {
      // Expired keys are outside the retention window: start fresh.
      await this.prisma.idempotencyRecord.delete({ where: { id: existing.id } });
    }

    // Claim the key BEFORE validating, so the loser of a concurrent
    // duplicate waits for the winner's response instead of tripping the
    // in-progress guard below. Failures delete the placeholder, so a
    // rejected request never burns the key.
    let recordId: string;
    try {
      const record = await this.prisma.idempotencyRecord.create({
        data: {
          userId,
          key,
          requestHash: hash,
          expiresAt: new Date(Date.now() + this.idempotencyTtlHours * 3_600_000),
        },
      });
      recordId = record.id;
    } catch (error) {
      if (isUniqueViolation(error)) return this.replayAfterRace(userId, key, hash);
      throw error;
    }

    try {
      if (post.status !== 'READY' && post.status !== 'SCHEDULED') {
        throw new ConflictException(
          `Only a READY or SCHEDULED post can be published; this post is ${post.status}.`,
        );
      }
      assertPublishable('READY', current.content, post.targetPlatforms, null);

      const prior = await this.prisma.delivery.findMany({
        where: { postId: post.id, postVersionId: current.id },
        select: { platform: true, state: true },
      });
      if (prior.some((d) => (ACTIVE_STATES as readonly string[]).includes(d.state))) {
        throw new ConflictException('Publishing is already in progress for this version.');
      }
      const published = new Set(
        prior.filter((d) => d.state === 'PUBLISHED').map((d) => d.platform),
      );
      const remaining = post.targetPlatforms.filter((platform) => !published.has(platform));
      if (remaining.length === 0) {
        throw new ConflictException('This version is already published to every target platform.');
      }

      const deliveries = await this.createDeliveries(userId, post.id, current.id, remaining, key);
      const views: DeliveryView[] = [];
      for (const delivery of deliveries) {
        views.push(await this.runAttempt(delivery.id, 1));
      }
      const body: PublishResultView = {
        postId: post.id,
        postVersionId: current.id,
        deliveries: views,
      };
      await this.prisma.idempotencyRecord.update({
        where: { id: recordId },
        data: { response: body as unknown as Prisma.InputJsonValue },
      });
      return body;
    } catch (error) {
      // A failed first request must not hold the key hostage. Deliveries
      // that were created stay; the in-progress guard blocks duplicates.
      await this.prisma.idempotencyRecord.deleteMany({
        where: { id: recordId, response: { equals: Prisma.DbNull } },
      });
      throw error;
    }
  }

  /** Lists the deliveries of one owned post, newest first. */
  async listDeliveries(userId: string, postId: string): Promise<DeliveryView[]> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, userId },
      select: { id: true },
    });
    if (!post) throw new NotFoundException('Post not found.');
    const deliveries = await this.prisma.delivery.findMany({
      where: { postId },
      orderBy: { createdAt: 'desc' },
      include: withAttemptCount,
    });
    return deliveries.map(deliveryView);
  }

  /** One owned delivery with its full attempt history. */
  async getDelivery(userId: string, deliveryId: string): Promise<DeliveryDetailView> {
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, userId },
      include: { ...withAttemptCount, attempts: { orderBy: { number: 'desc' } } },
    });
    if (!delivery) throw new NotFoundException('Delivery not found.');
    const { attempts, ...rest } = delivery;
    return { ...deliveryView(rest as Delivery & { _count: { attempts: number } }), attempts };
  }

  /** Starts a new attempt for a delivery waiting for or out of retries. */
  async retry(userId: string, deliveryId: string): Promise<DeliveryView> {
    const delivery = await this.loadOwnedDelivery(userId, deliveryId);
    if (!(RETRYABLE_STATES as readonly string[]).includes(delivery.state)) {
      throw new ConflictException(
        `Only a delivery in RETRY_WAITING or FAILED can be retried; this one is ${delivery.state}.`,
      );
    }
    const attempts = await this.prisma.publishAttempt.count({ where: { deliveryId } });
    if (attempts >= this.maxAttempts) {
      throw new ConflictException(
        'The retry budget is exhausted. Publish the post again with a new Idempotency-Key to start a fresh delivery.',
      );
    }
    return this.runAttempt(delivery.id, attempts + 1);
  }

  /**
   * Resolves an ambiguous outcome by resending the SAME platform idempotency
   * key: if the platform stored the post, it answers with a deduplicated
   * replay and no duplicate is created; if it never did, this is the first
   * real publish. Either way the delivery reaches a safe state.
   */
  async reconcile(userId: string, deliveryId: string): Promise<DeliveryView> {
    const delivery = await this.loadOwnedDelivery(userId, deliveryId);
    if (delivery.state !== 'RECONCILIATION_REQUIRED') {
      throw new ConflictException(
        `Only a delivery in RECONCILIATION_REQUIRED can be reconciled; this one is ${delivery.state}.`,
      );
    }
    const attempts = await this.prisma.publishAttempt.count({ where: { deliveryId } });
    return this.runAttempt(delivery.id, attempts + 1);
  }

  private async loadOwnedDelivery(userId: string, deliveryId: string): Promise<Delivery> {
    const delivery = await this.prisma.delivery.findFirst({ where: { id: deliveryId, userId } });
    if (!delivery) throw new NotFoundException('Delivery not found.');
    return delivery;
  }

  private requestHash(postId: string, postVersionId: string, platforms: Platform[]): string {
    const normalized = JSON.stringify({
      postId,
      postVersionId,
      platforms: [...platforms].sort(),
    });
    return createHash('sha256').update(normalized).digest('hex');
  }

  private async replayAfterRace(
    userId: string,
    key: string,
    hash: string,
  ): Promise<PublishResultView> {
    const record = await this.prisma.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
    });
    if (!record) throw new ConflictException('Idempotency record disappeared; retry the request.');
    if (record.requestHash !== hash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with a different request. Use a new key.',
      );
    }
    if (record.response) return record.response as unknown as PublishResultView;
    return this.waitForStoredResponse(record.id);
  }

  private async waitForStoredResponse(recordId: string): Promise<PublishResultView> {
    const deadline = Date.now() + RACE_WAIT_MS;
    while (Date.now() < deadline) {
      const record = await this.prisma.idempotencyRecord.findUnique({ where: { id: recordId } });
      if (record?.response) return record.response as unknown as PublishResultView;
      if (!record) {
        throw new ConflictException('The publish request holding this key failed; try again.');
      }
      await sleep(RACE_POLL_MS);
    }
    throw new ConflictException(
      'A publish request with this Idempotency-Key is still in progress. Try again shortly.',
    );
  }

  private async createDeliveries(
    userId: string,
    postId: string,
    postVersionId: string,
    platforms: Platform[],
    key: string,
  ): Promise<Delivery[]> {
    try {
      return await this.prisma.$transaction(
        platforms.map((platform) =>
          this.prisma.delivery.create({
            data: {
              userId,
              postId,
              postVersionId,
              platform,
              idempotencyKey: `${key}:${platform}`,
            },
          }),
        ),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Publishing is already in progress for this version.');
      }
      throw error;
    }
  }

  /**
   * Runs one publication attempt: marks the delivery IN_PROGRESS, calls the
   * platform, then persists the attempt and the resulting state in one go.
   * A crash between the call and the write leaves the delivery IN_PROGRESS;
   * recovering those is worker territory (Phase 6).
   */
  private async runAttempt(deliveryId: string, attemptNumber: number): Promise<DeliveryView> {
    const delivery = await this.prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      include: { postVersion: true },
    });
    await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: { state: 'IN_PROGRESS' },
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
      // A misbehaving adapter is a transient error, never a crash of the API.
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

/** Header validation shared by the publish endpoint. */
export function assertIdempotencyKey(key: string | undefined): string {
  if (!key || key.length > 200) {
    throw new BadRequestException('The Idempotency-Key header is required (1-200 characters).');
  }
  return key;
}
