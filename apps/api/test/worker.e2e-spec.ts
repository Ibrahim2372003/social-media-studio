import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Platform } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  PublisherRegistry,
  PublishOutcome,
  PublishRequest,
  SocialPublisher,
  SOCIAL_PUBLISHERS,
} from '../src/publishing/publisher.js';
import { DeliveryQueue } from '../src/worker/delivery-queue.js';
import { DeliveryRunner } from '../src/worker/delivery-runner.service.js';
import { DeliveryScheduler } from '../src/worker/delivery-scheduler.service.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { DELIVERY_QUEUE } from '../src/worker/worker-rules.js';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;
const PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM'];

interface FakeState {
  queues: Map<Platform, PublishOutcome[]>;
  calls: { platform: Platform; request: PublishRequest }[];
}

class FakePublisher implements SocialPublisher {
  constructor(
    readonly platform: Platform,
    private readonly state: FakeState,
  ) {}

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    this.state.calls.push({ platform: this.platform, request });
    const next = (this.state.queues.get(this.platform) ?? []).shift();
    if (next) return next;
    return { kind: 'PUBLISHED', remoteId: `remote-${this.state.calls.length}`, httpStatus: 201 };
  }
}

/** Records enqueue calls; the real BullMQ queue is covered in its own suite. */
class FakeQueue implements DeliveryQueue {
  jobs: { deliveryId: string; jobId: string; delayMs: number }[] = [];
  async enqueue(deliveryId: string, jobId: string, delayMs: number): Promise<void> {
    this.jobs.push({ deliveryId, jobId, delayMs });
  }
  async close(): Promise<void> {}
}

describeDb('Worker (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let runner: DeliveryRunner;
  let scheduler: DeliveryScheduler;
  let token: string;
  const state: FakeState = { queues: new Map(), calls: [] };
  const queue = new FakeQueue();

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

  /** A READY post, then flipped to SCHEDULED at `scheduledAt` directly in the database. */
  async function scheduledPost(
    platforms: Platform[],
    scheduledAt: Date,
    content = 'Scheduled post',
  ): Promise<string> {
    const created = await http()
      .post('/posts')
      .set(auth())
      .send({ content, targetPlatforms: platforms })
      .expect(201);
    await http()
      .post(`/posts/${created.body.id}/status`)
      .set(auth())
      .send({ status: 'READY' })
      .expect(200);
    await prisma.post.update({
      where: { id: created.body.id },
      data: { status: 'SCHEDULED', scheduledAt },
    });
    return created.body.id as string;
  }

  const past = () => new Date(Date.now() - 60_000);

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, WorkerModule] })
      .overrideProvider(SOCIAL_PUBLISHERS)
      .useFactory({
        factory: () => {
          const publishers = new Map<Platform, SocialPublisher>();
          for (const platform of PLATFORMS) {
            publishers.set(platform, new FakePublisher(platform, state));
          }
          return new PublisherRegistry(publishers);
        },
      })
      .overrideProvider(DELIVERY_QUEUE)
      .useValue(queue)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    runner = app.get(DeliveryRunner);
    scheduler = app.get(DeliveryScheduler);
  });

  afterAll(async () => {
    await prisma.user.deleteMany();
    await app.close();
  });

  beforeEach(async () => {
    await prisma.user.deleteMany();
    state.queues = new Map();
    state.calls = [];
    queue.jobs = [];
    const res = await http()
      .post('/auth/register')
      .send({ email: 'worker@example.com', password: 'phase6-test-password' })
      .expect(201);
    token = res.body.accessToken as string;
  });

  it('turns a due scheduled post into deliveries and publishes them once', async () => {
    const postId = await scheduledPost(['X', 'LINKEDIN'], past());
    const report = await scheduler.sweep();
    expect(report.scheduledDeliveries).toBe(2);
    expect(report.enqueued).toBe(2);
    expect(queue.jobs.every((j) => j.delayMs === 0)).toBe(true);

    const deliveries = await prisma.delivery.findMany({ where: { postId } });
    expect(deliveries.map((d) => d.state)).toEqual(['PENDING', 'PENDING']);
    for (const job of queue.jobs) expect(await runner.process(job.deliveryId)).toBe('ran');

    const after = await prisma.delivery.findMany({ where: { postId } });
    expect(after.every((d) => d.state === 'PUBLISHED' && d.leaseExpiresAt === null)).toBe(true);
    expect(state.calls).toHaveLength(2);

    // Another sweep must not schedule or publish anything again.
    const second = await scheduler.sweep();
    expect(second).toEqual({ scheduledDeliveries: 0, recovered: 0, enqueued: 0 });
    expect(state.calls).toHaveLength(2);
  });

  it('leaves a scheduled post alone before its time', async () => {
    await scheduledPost(['X'], new Date(Date.now() + 3_600_000));
    const report = await scheduler.sweep();
    expect(report).toEqual({ scheduledDeliveries: 0, recovered: 0, enqueued: 0 });
    expect(await prisma.delivery.count()).toBe(0);
  });

  it('creates each scheduled delivery once when sweeps race', async () => {
    await scheduledPost(['X', 'LINKEDIN'], past());
    await Promise.all([scheduler.sweep(), scheduler.sweep(), scheduler.sweep()]);
    expect(await prisma.delivery.count()).toBe(2);
  });

  it('does not publish a post that was moved out of SCHEDULED before its time', async () => {
    const postId = await scheduledPost(['X'], past());
    await http().post(`/posts/${postId}/status`).set(auth()).send({ status: 'READY' }).expect(200);
    const report = await scheduler.sweep();
    expect(report).toEqual({ scheduledDeliveries: 0, recovered: 0, enqueued: 0 });
    expect(await prisma.delivery.count()).toBe(0);
  });

  it('runs a delivery once even when the same job arrives many times', async () => {
    await scheduledPost(['X'], past());
    await scheduler.sweep();
    const deliveryId = queue.jobs[0].deliveryId;
    const results = await Promise.all(Array.from({ length: 6 }, () => runner.process(deliveryId)));
    expect(results.filter((r) => r === 'ran')).toHaveLength(1);
    expect(results.filter((r) => r === 'skipped')).toHaveLength(5);
    expect(state.calls).toHaveLength(1);
    expect(await prisma.publishAttempt.count()).toBe(1);
  });

  it('never runs a delivery before its retry time and re-queues it with the right delay', async () => {
    state.queues.set('X', [
      { kind: 'RATE_LIMITED', message: 'slow down', httpStatus: 429, retryAfterSeconds: 120 },
    ]);
    await scheduledPost(['X'], past());
    await scheduler.sweep();
    const deliveryId = queue.jobs[0].deliveryId;
    expect(await runner.process(deliveryId)).toBe('ran');

    const waiting = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(waiting.state).toBe('RETRY_WAITING');
    expect(waiting.nextRetryAt!.getTime()).toBeGreaterThan(Date.now() + 110_000);

    // An early job does not publish; it goes back to the queue for later.
    queue.jobs = [];
    expect(await runner.process(deliveryId)).toBe('deferred');
    expect(state.calls).toHaveLength(1);
    expect(queue.jobs).toHaveLength(1);
    expect(queue.jobs[0].delayMs).toBeGreaterThan(100_000);
    expect(queue.jobs[0].delayMs).toBeLessThanOrEqual(120_000);
  });

  it('enqueues a retry that falls inside the sweep lookahead with its delay', async () => {
    state.queues.set('X', [
      { kind: 'RATE_LIMITED', message: 'slow down', httpStatus: 429, retryAfterSeconds: 5 },
    ]);
    await scheduledPost(['X'], past());
    await scheduler.sweep();
    await runner.process(queue.jobs[0].deliveryId);
    queue.jobs = [];
    // 5s is inside the default 15s lookahead; a 2 minute wait would not be.
    const report = await scheduler.sweep();
    expect(report.enqueued).toBe(1);
    expect(queue.jobs[0].delayMs).toBeGreaterThan(0);
    expect(queue.jobs[0].delayMs).toBeLessThanOrEqual(5000);
  });

  it('completes a retried delivery once it is due', async () => {
    state.queues.set('X', [{ kind: 'TRANSIENT_ERROR', message: 'platform down', httpStatus: 503 }]);
    await scheduledPost(['X'], past());
    await scheduler.sweep();
    const deliveryId = queue.jobs[0].deliveryId;
    await runner.process(deliveryId);
    await prisma.delivery.update({ where: { id: deliveryId }, data: { nextRetryAt: past() } });

    expect(await runner.process(deliveryId)).toBe('ran');
    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      include: { attempts: { orderBy: { number: 'asc' } } },
    });
    expect(delivery.state).toBe('PUBLISHED');
    expect(delivery.attempts.map((a) => a.outcome)).toEqual(['TRANSIENT_ERROR', 'SUCCESS']);
    // Both attempts used the same platform idempotency key.
    expect(new Set(state.calls.map((c) => c.request.idempotencyKey)).size).toBe(1);
  });

  it('does not auto-publish an ambiguous delivery', async () => {
    state.queues.set('X', [{ kind: 'AMBIGUOUS', message: 'timeout', httpStatus: null }]);
    await scheduledPost(['X'], past());
    await scheduler.sweep();
    const deliveryId = queue.jobs[0].deliveryId;
    await runner.process(deliveryId);
    queue.jobs = [];
    const report = await scheduler.sweep();
    expect(report.enqueued).toBe(0);
    expect(await runner.process(deliveryId)).toBe('skipped');
    expect(state.calls).toHaveLength(1);
  });

  describe('crash recovery', () => {
    async function stuckDelivery(leaseOffsetMs: number): Promise<string> {
      await scheduledPost(['X'], past());
      await scheduler.sweep();
      const deliveryId = queue.jobs[0].deliveryId;
      // Simulates a worker that claimed the delivery and then died.
      await prisma.delivery.update({
        where: { id: deliveryId },
        data: { state: 'IN_PROGRESS', leaseExpiresAt: new Date(Date.now() + leaseOffsetMs) },
      });
      queue.jobs = [];
      return deliveryId;
    }

    it('recovers an expired lease, then retries with the same platform key', async () => {
      const deliveryId = await stuckDelivery(-1000);
      const report = await scheduler.sweep();
      expect(report.recovered).toBe(1);
      expect(report.enqueued).toBe(1);

      const recovered = await prisma.delivery.findUniqueOrThrow({
        where: { id: deliveryId },
        include: { attempts: true },
      });
      expect(recovered.state).toBe('RETRY_WAITING');
      expect(recovered.attempts).toHaveLength(1);
      expect(recovered.attempts[0].outcome).toBe('AMBIGUOUS');
      expect(state.calls).toHaveLength(0);

      expect(await runner.process(deliveryId)).toBe('ran');
      const done = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
      expect(done.state).toBe('PUBLISHED');
      expect(state.calls[0].request.idempotencyKey).toBe(done.idempotencyKey);
    });

    it('leaves a delivery with a live lease alone', async () => {
      const deliveryId = await stuckDelivery(60_000);
      const report = await scheduler.sweep();
      expect(report.recovered).toBe(0);
      expect((await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).state).toBe(
        'IN_PROGRESS',
      );
    });

    it('lets two concurrent sweeps recover a stuck delivery only once', async () => {
      const deliveryId = await stuckDelivery(-1000);
      await Promise.all([scheduler.sweep(), scheduler.sweep()]);
      expect(await prisma.publishAttempt.count({ where: { deliveryId } })).toBe(1);
    });

    it('fails a delivery that already used its whole attempt budget', async () => {
      const deliveryId = await stuckDelivery(-1000);
      for (let number = 1; number <= 5; number++) {
        await prisma.publishAttempt.create({
          data: { deliveryId, number, outcome: 'TRANSIENT_ERROR', startedAt: new Date() },
        });
      }
      await scheduler.sweep();
      expect((await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).state).toBe(
        'FAILED',
      );
    });
  });

  it('holds the lease during an immediate publish and releases it afterwards', async () => {
    const created = await http()
      .post('/posts')
      .set(auth())
      .send({ content: 'Now', targetPlatforms: ['X'] })
      .expect(201);
    await http()
      .post(`/posts/${created.body.id}/status`)
      .set(auth())
      .send({ status: 'READY' })
      .expect(200);
    await http()
      .post(`/posts/${created.body.id}/publish`)
      .set(auth())
      .set('Idempotency-Key', 'k-lease')
      .expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow();
    expect(delivery.state).toBe('PUBLISHED');
    expect(delivery.leaseExpiresAt).toBeNull();
  });
});
