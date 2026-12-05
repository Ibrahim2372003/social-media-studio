import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { PublishingService } from './publishing.service.js';

const POST = {
  id: 'p1',
  status: 'READY',
  targetPlatforms: ['TELEGRAM'],
  versions: [{ id: 'v1', content: 'one platform, one post' }],
};

/** The same hash publish() computes for this post, version and targets. */
const HASH = createHash('sha256')
  .update(JSON.stringify({ postId: 'p1', postVersionId: 'v1', platforms: ['TELEGRAM'] }))
  .digest('hex');

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    postId: 'p1',
    postVersionId: 'v1',
    platform: 'TELEGRAM',
    state: 'PUBLISHED',
    remoteId: '42',
    attemptCount: 1,
    nextRetryAt: null,
    lastError: null,
    createdAt: new Date('2026-12-05T00:00:00Z'),
    updatedAt: new Date('2026-12-05T00:00:00Z'),
    ...overrides,
  };
}

/** Builds the service over fakes: no PostgreSQL, no platform calls. */
function build(
  options: {
    prior?: Array<{ id: string; platform: string; state: string }>;
    attempts?: number;
    stored?: unknown;
  } = {},
) {
  const deliveryFindMany = jest.fn().mockResolvedValue(options.prior ?? []);
  const deliveryCreate = jest.fn((args: { data: { platform: string } }) =>
    Promise.resolve({ ...args.data, id: `new-${args.data.platform}` }),
  );
  const attemptCount = jest.fn().mockResolvedValue(options.attempts ?? 0);
  const claim = jest.fn().mockResolvedValue(true);
  const runClaimed = jest.fn((deliveryId: string, attemptNumber: number) =>
    Promise.resolve(view({ id: deliveryId, attemptCount: attemptNumber })),
  );
  const recordUpdate = jest.fn().mockResolvedValue({});
  const recordFindUnique = jest.fn().mockResolvedValue(
    options.stored === undefined
      ? null
      : {
          id: 'rec1',
          requestHash: HASH,
          response: options.stored,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
  );

  const prisma = {
    post: { findFirst: jest.fn().mockResolvedValue(POST) },
    idempotencyRecord: {
      findUnique: recordFindUnique,
      create: jest.fn().mockResolvedValue({ id: 'rec1' }),
      update: recordUpdate,
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    delivery: { findMany: deliveryFindMany, create: deliveryCreate },
    publishAttempt: { count: attemptCount },
    $transaction: jest.fn((operations: unknown[]) => Promise.all(operations)),
  } as unknown as PrismaService;
  const executor = { claim, runClaimed, maxAttempts: 5 } as unknown as DeliveryExecutor;
  const config = { get: () => undefined } as unknown as ConfigService;

  const service = new PublishingService(prisma, executor, config);
  return { service, deliveryCreate, claim, runClaimed, recordUpdate };
}

describe('publish', () => {
  it('retries a delivery that failed instead of replaying the failure', async () => {
    const { service, deliveryCreate, claim, runClaimed } = build({
      prior: [{ id: 'd1', platform: 'TELEGRAM', state: 'FAILED' }],
      attempts: 1,
      stored: { postId: 'p1', postVersionId: 'v1', deliveries: [view({ state: 'FAILED' })] },
    });

    const result = await service.publish('u1', 'p1', 'key-1');

    expect(deliveryCreate).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledWith('d1', ['RETRY_WAITING', 'FAILED']);
    expect(runClaimed).toHaveBeenCalledWith('d1', 2);
    expect(result.deliveries).toHaveLength(1);
  });

  it('replays a result that is already fully published', async () => {
    const stored = { postId: 'p1', postVersionId: 'v1', deliveries: [view()] };
    const { service, claim, runClaimed } = build({
      prior: [{ id: 'd1', platform: 'TELEGRAM', state: 'PUBLISHED' }],
      stored,
    });

    const result = await service.publish('u1', 'p1', 'key-1');

    expect(result).toEqual(stored);
    expect(claim).not.toHaveBeenCalled();
    expect(runClaimed).not.toHaveBeenCalled();
  });

  it('refuses when the retry budget is used up, before running anything', async () => {
    const { service, claim } = build({
      prior: [{ id: 'd1', platform: 'TELEGRAM', state: 'FAILED' }],
      attempts: 5,
      stored: { postId: 'p1', postVersionId: 'v1', deliveries: [view({ state: 'FAILED' })] },
    });

    await expect(service.publish('u1', 'p1', 'key-1')).rejects.toBeInstanceOf(ConflictException);
    expect(claim).not.toHaveBeenCalled();
  });

  it('creates a delivery for a platform that has none yet', async () => {
    const { service, deliveryCreate, runClaimed } = build({ prior: [] });

    const result = await service.publish('u1', 'p1', 'key-1');

    expect(deliveryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ platform: 'TELEGRAM', idempotencyKey: 'key-1:TELEGRAM' }),
    });
    expect(runClaimed).toHaveBeenCalledWith('new-TELEGRAM', 1);
    expect(result.deliveries).toHaveLength(1);
  });
});
