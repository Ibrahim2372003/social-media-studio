import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Delivery, DeliveryState, Platform, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertPublishable } from '../posts/post-rules.js';
import { ACTIVE_STATES, RETRYABLE_STATES } from './delivery-rules.js';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { DeliveryDetailView, DeliveryView, PublishResultView, deliveryView } from './dto.js';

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
    private readonly executor: DeliveryExecutor,
    config: ConfigService,
  ) {
    this.maxAttempts = this.executor.maxAttempts;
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
    // The key may come back with a stored result whose deliveries failed. That
    // is the user pressing "Publish now" again on a post that did not go out,
    // and replaying the failure would silently do nothing; the request below
    // retries those deliveries instead. A stored result that is fully
    // published is replayed untouched.
    let recordId: string | undefined;
    if (existing && existing.expiresAt.getTime() > Date.now()) {
      if (existing.requestHash !== hash) {
        throw new ConflictException(
          'This Idempotency-Key was already used with a different request. Use a new key.',
        );
      }
      const stored = existing.response as unknown as PublishResultView | null;
      if (!stored) return this.waitForStoredResponse(existing.id);
      if (stored.deliveries.every((delivery) => delivery.state === 'PUBLISHED')) return stored;
      recordId = existing.id;
    }
    if (existing && !recordId) {
      // Expired keys are outside the retention window: start fresh.
      await this.prisma.idempotencyRecord.delete({ where: { id: existing.id } });
    }

    // Claim the key BEFORE validating, so the loser of a concurrent
    // duplicate waits for the winner's response instead of tripping the
    // in-progress guard below. Failures delete the placeholder, so a
    // rejected request never burns the key.
    if (!recordId) {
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
    }
    if (!recordId) throw new ConflictException('Could not claim this Idempotency-Key; try again.');
    const claimedRecordId = recordId;

    try {
      // APPROVED belongs here: the approval round ends with a post that is ready to
      // go, and the UI offers "Publish now" for it (see canPublish in Publishing.tsx).
      const publishable =
        post.status === 'READY' || post.status === 'SCHEDULED' || post.status === 'APPROVED';
      if (!publishable) {
        throw new ConflictException(
          `Only a READY, APPROVED or SCHEDULED post can be published; this post is ${post.status}.`,
        );
      }
      assertPublishable('READY', current.content, post.targetPlatforms, null);

      const prior = await this.prisma.delivery.findMany({
        where: { postId: post.id, postVersionId: current.id },
        select: { id: true, platform: true, state: true },
      });
      if (prior.some((d) => (ACTIVE_STATES as readonly string[]).includes(d.state))) {
        throw new ConflictException('Publishing is already in progress for this version.');
      }
      const published = new Set(
        prior.filter((d) => d.state === 'PUBLISHED').map((d) => d.platform),
      );
      if (post.targetPlatforms.every((platform) => published.has(platform))) {
        throw new ConflictException('This version is already published to every target platform.');
      }

      // A platform whose delivery already failed gets another attempt on the
      // SAME delivery, so the platform's idempotency key is unchanged and a
      // publish that did go through remotely can never become a second post.
      const retryable = new Map(
        prior
          .filter(
            (d) =>
              !published.has(d.platform) &&
              (RETRYABLE_STATES as readonly string[]).includes(d.state),
          )
          .map((d) => [d.platform, d.id] as const),
      );
      const remaining = post.targetPlatforms.filter(
        (platform) => !published.has(platform) && !retryable.has(platform),
      );

      // Check every retry budget before running anything, so one exhausted
      // platform cannot leave the others published and the request half done.
      const retryAttempts = new Map<Platform, number>();
      for (const [platform, deliveryId] of retryable) {
        const attempts = await this.prisma.publishAttempt.count({ where: { deliveryId } });
        if (attempts >= this.maxAttempts) {
          throw new ConflictException(
            `The retry budget for ${platform} is used up (${attempts} of ${this.maxAttempts} attempts). ` +
              'Edit the post to start a new version, then publish that.',
          );
        }
        retryAttempts.set(platform, attempts + 1);
      }

      const created = await this.createDeliveries(userId, post.id, current.id, remaining, key);
      const views: DeliveryView[] = [];
      for (const delivery of created) {
        views.push(await this.runAttempt(delivery.id, 1));
      }
      for (const [platform, deliveryId] of retryable) {
        views.push(
          await this.runAttempt(deliveryId, retryAttempts.get(platform) ?? 1, RETRYABLE_STATES),
        );
      }
      const body: PublishResultView = {
        postId: post.id,
        postVersionId: current.id,
        deliveries: views,
      };
      await this.prisma.idempotencyRecord.update({
        where: { id: claimedRecordId },
        data: {
          response: body as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + this.idempotencyTtlHours * 3_600_000),
        },
      });
      return body;
    } catch (error) {
      // A failed first request must not hold the key hostage. Deliveries
      // that were created stay; the in-progress guard blocks duplicates.
      await this.prisma.idempotencyRecord.deleteMany({
        where: { id: claimedRecordId, response: { equals: Prisma.DbNull } },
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
    return this.runAttempt(delivery.id, attempts + 1, RETRYABLE_STATES);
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
    return this.runAttempt(delivery.id, attempts + 1, ['RECONCILIATION_REQUIRED']);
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
   * Immediate (API-side) attempt: claims the delivery atomically, then runs
   * it through the shared executor. Losing the claim means a worker or
   * another request already owns this delivery.
   */
  private async runAttempt(
    deliveryId: string,
    attemptNumber: number,
    from: readonly DeliveryState[] = ['PENDING'],
  ): Promise<DeliveryView> {
    if (!(await this.executor.claim(deliveryId, from))) {
      throw new ConflictException('This delivery is already being processed.');
    }
    return this.executor.runClaimed(deliveryId, attemptNumber);
  }
}

/** Header validation shared by the publish endpoint. */
export function assertIdempotencyKey(key: string | undefined): string {
  if (!key || key.length > 200) {
    throw new BadRequestException('The Idempotency-Key header is required (1-200 characters).');
  }
  return key;
}
