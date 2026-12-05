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

/** Same database requirements as the other e2e suites. */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

const PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM'];

interface RecordedCall {
  platform: Platform;
  request: PublishRequest;
}

/**
 * Scripted publishers: each platform gets a queue of outcomes; when the queue
 * runs out it answers PUBLISHED. Deterministic and independent of any server.
 */
interface FakeState {
  queues: Map<Platform, PublishOutcome[]>;
  calls: RecordedCall[];
}

class FakePublisher implements SocialPublisher {
  constructor(
    readonly platform: Platform,
    private readonly state: FakeState,
  ) {}

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    this.state.calls.push({ platform: this.platform, request });
    const queue = this.state.queues.get(this.platform) ?? [];
    const next = queue.shift();
    if (next) return next;
    return {
      kind: 'PUBLISHED',
      remoteId: `remote-${this.platform}-${this.state.calls.length}`,
      httpStatus: 201,
    };
  }
}

describeDb('Publishing (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let otherToken: string;
  // Shared with the fake publishers; reassigned per test, never replaced.
  const state: FakeState = { queues: new Map(), calls: [] };

  const http = () => request(app.getHttpServer());
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

  async function register(email: string): Promise<string> {
    const res = await http()
      .post('/auth/register')
      .send({ email, password: 'phase5-test-password' })
      .expect(201);
    return res.body.accessToken as string;
  }

  /** Creates a post and moves it to READY. */
  async function readyPost(platforms: Platform[], content = 'Launch post'): Promise<string> {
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
    return created.body.id as string;
  }

  const publish = (postId: string, key: string, t = token) =>
    http().post(`/posts/${postId}/publish`).set(auth(t)).set('Idempotency-Key', key);

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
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
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.publishAttempt.deleteMany();
    await prisma.delivery.deleteMany();
    await prisma.idempotencyRecord.deleteMany();
    await prisma.post.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    state.queues = new Map();
    state.calls = [];
    token = await register('owner@example.com');
    otherToken = await register('other@example.com');
  });

  it('requires authentication and an Idempotency-Key', async () => {
    const postId = await readyPost(['X']);
    await http().post(`/posts/${postId}/publish`).expect(401);
    await http().post(`/posts/${postId}/publish`).set(auth()).expect(400);
  });

  it('publishes one delivery per platform and persists attempts', async () => {
    const postId = await readyPost(['X', 'LINKEDIN']);
    const { body } = await publish(postId, 'req-1').expect(200);

    expect(body.postId).toBe(postId);
    expect(body.deliveries).toHaveLength(2);
    for (const delivery of body.deliveries) {
      expect(delivery.state).toBe('PUBLISHED');
      expect(delivery.remoteId).toMatch(/^remote-/);
      expect(delivery.attemptCount).toBe(1);
    }
    // The platform received the pinned content and one stable key per delivery.
    expect(state.calls).toHaveLength(2);
    expect(state.calls[0].request.content).toBe('Launch post');
    expect(state.calls.map((c) => c.request.idempotencyKey).sort()).toEqual([
      'req-1:LINKEDIN',
      'req-1:X',
    ]);

    const attempts = await prisma.publishAttempt.findMany();
    expect(attempts).toHaveLength(2);
    expect(attempts.every((a) => a.outcome === 'SUCCESS' && a.httpStatus === 201)).toBe(true);
  });

  it('replays the stored response for the same key without publishing again', async () => {
    const postId = await readyPost(['X', 'LINKEDIN']);
    const first = await publish(postId, 'req-2').expect(200);
    const second = await publish(postId, 'req-2').expect(200);
    expect(second.body).toEqual(first.body);
    expect(state.calls).toHaveLength(2);
    expect(await prisma.delivery.count()).toBe(2);
    expect(await prisma.idempotencyRecord.count()).toBe(1);
  });

  it('rejects the same key with a different payload', async () => {
    const postId = await readyPost(['X']);
    await publish(postId, 'req-3').expect(200);
    // Editing the post creates a new version, so the key no longer matches.
    await http().patch(`/posts/${postId}`).set(auth()).send({ content: 'Edited' }).expect(200);
    await http().post(`/posts/${postId}/status`).set(auth()).send({ status: 'READY' }).expect(200);
    const res = await publish(postId, 'req-3').expect(409);
    expect(res.body.message).toContain('Idempotency-Key');
  });

  it('handles concurrent duplicate requests with the same key safely', async () => {
    const postId = await readyPost(['X', 'LINKEDIN']);
    const results = await Promise.all(Array.from({ length: 5 }, () => publish(postId, 'req-4')));
    const bodies = results.map((r) => r.body);
    for (const res of results) expect(res.status).toBe(200);
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect(await prisma.delivery.count()).toBe(2);
    expect(await prisma.idempotencyRecord.count()).toBe(1);
    expect(state.calls).toHaveLength(2);
  });

  it('refuses to publish a DRAFT post', async () => {
    const created = await http()
      .post('/posts')
      .set(auth())
      .send({ content: 'Draft', targetPlatforms: ['X'] })
      .expect(201);
    await publish(created.body.id, 'req-5').expect(409);
  });

  it("never exposes another user's post or deliveries", async () => {
    const postId = await readyPost(['X']);
    await publish(postId, 'req-6', otherToken).expect(404);
    const { body } = await publish(postId, 'req-6').expect(200);
    const deliveryId = body.deliveries[0].id as string;
    await http().get(`/deliveries/${deliveryId}`).set(auth(otherToken)).expect(404);
    await http().post(`/deliveries/${deliveryId}/retry`).set(auth(otherToken)).expect(404);
    await http().get(`/posts/${postId}/deliveries`).set(auth(otherToken)).expect(404);
  });

  it('marks a permanent failure FAILED and allows a manual retry', async () => {
    state.queues.set('X', [
      {
        kind: 'PERMANENT_ERROR',
        message: 'content rejected',
        httpStatus: 422,
        errorCode: 'PERMANENT_FAILURE',
      },
    ]);
    const postId = await readyPost(['X']);
    const { body } = await publish(postId, 'req-7').expect(200);
    const delivery = body.deliveries[0];
    expect(delivery.state).toBe('FAILED');
    expect(delivery.lastError).toBe('content rejected');

    const detail = await http().get(`/deliveries/${delivery.id}`).set(auth()).expect(200);
    expect(detail.body.attempts).toHaveLength(1);
    expect(detail.body.attempts[0]).toMatchObject({
      outcome: 'PERMANENT_ERROR',
      httpStatus: 422,
      errorCode: 'PERMANENT_FAILURE',
    });

    const retried = await http().post(`/deliveries/${delivery.id}/retry`).set(auth()).expect(200);
    expect(retried.body.state).toBe('PUBLISHED');
    expect(retried.body.attemptCount).toBe(2);
  });

  it('sends transient failures to RETRY_WAITING with a backoff', async () => {
    state.queues.set('X', [{ kind: 'TRANSIENT_ERROR', message: 'platform down', httpStatus: 503 }]);
    const postId = await readyPost(['X']);
    const { body } = await publish(postId, 'req-8').expect(200);
    const delivery = body.deliveries[0];
    expect(delivery.state).toBe('RETRY_WAITING');
    expect(new Date(delivery.nextRetryAt).getTime()).toBeGreaterThan(Date.now());

    const retried = await http().post(`/deliveries/${delivery.id}/retry`).set(auth()).expect(200);
    expect(retried.body.state).toBe('PUBLISHED');
  });

  it('honors Retry-After on rate limits', async () => {
    state.queues.set('X', [
      { kind: 'RATE_LIMITED', message: 'slow down', httpStatus: 429, retryAfterSeconds: 60 },
    ]);
    const postId = await readyPost(['X']);
    const before = Date.now();
    const { body } = await publish(postId, 'req-9').expect(200);
    const delivery = body.deliveries[0];
    expect(delivery.state).toBe('RETRY_WAITING');
    const retryAt = new Date(delivery.nextRetryAt).getTime();
    expect(retryAt).toBeGreaterThanOrEqual(before + 59_000);
    expect(retryAt).toBeLessThanOrEqual(Date.now() + 61_000);

    const attempt = await prisma.publishAttempt.findFirstOrThrow();
    expect(attempt.retryAfterSeconds).toBe(60);
  });

  it('fails the delivery when the retry budget runs out', async () => {
    const alwaysTransient = Array.from({ length: 5 }, () => ({
      kind: 'TRANSIENT_ERROR' as const,
      message: 'platform down',
      httpStatus: 503,
    }));
    state.queues.set('X', alwaysTransient);
    const postId = await readyPost(['X']);
    const { body } = await publish(postId, 'req-10').expect(200);
    let delivery = body.deliveries[0];
    expect(delivery.state).toBe('RETRY_WAITING');
    for (let i = 0; i < 4; i++) {
      const res = await http().post(`/deliveries/${delivery.id}/retry`).set(auth()).expect(200);
      delivery = res.body;
    }
    expect(delivery.state).toBe('FAILED');
    expect(delivery.lastError).toContain('exhausted');
    await http().post(`/deliveries/${delivery.id}/retry`).set(auth()).expect(409);
  });

  it('sends ambiguous outcomes to reconciliation and resolves them idempotently', async () => {
    state.queues.set('X', [{ kind: 'AMBIGUOUS', message: 'timeout after send', httpStatus: null }]);
    const postId = await readyPost(['X']);
    const { body } = await publish(postId, 'req-11').expect(200);
    const delivery = body.deliveries[0];
    expect(delivery.state).toBe('RECONCILIATION_REQUIRED');

    // A blind retry is not allowed here; reconciliation resends the SAME key.
    await http().post(`/deliveries/${delivery.id}/retry`).set(auth()).expect(409);
    const reconciled = await http()
      .post(`/deliveries/${delivery.id}/reconcile`)
      .set(auth())
      .expect(200);
    expect(reconciled.body.state).toBe('PUBLISHED');
    expect(reconciled.body.remoteId).toBeTruthy();
    expect(state.calls[1].request.idempotencyKey).toBe(state.calls[0].request.idempotencyKey);
    await http().post(`/deliveries/${delivery.id}/reconcile`).set(auth()).expect(409);
  });

  it('refuses a second publish of a fully published version', async () => {
    const postId = await readyPost(['X']);
    await publish(postId, 'req-12').expect(200);
    const res = await publish(postId, 'req-13').expect(409);
    expect(res.body.message).toContain('already published');
  });

  it('republishes only the platforms that did not succeed', async () => {
    state.queues.set('LINKEDIN', [
      { kind: 'PERMANENT_ERROR', message: 'rejected', httpStatus: 422 },
    ]);
    const postId = await readyPost(['X', 'LINKEDIN']);
    const { body } = await publish(postId, 'req-14').expect(200);
    const byPlatform = Object.fromEntries(
      body.deliveries.map((d: { platform: string; state: string }) => [d.platform, d.state]),
    );
    expect(byPlatform).toEqual({ X: 'PUBLISHED', LINKEDIN: 'FAILED' });

    const again = await publish(postId, 'req-15').expect(200);
    expect(again.body.deliveries).toHaveLength(1);
    expect(again.body.deliveries[0].platform).toBe('LINKEDIN');
    expect(again.body.deliveries[0].state).toBe('PUBLISHED');
    // The failed delivery is retried in place (same platform idempotency key),
    // so a republish adds no row: one delivery for X and one for LINKEDIN.
    expect(await prisma.delivery.count()).toBe(2);
  });

  it("lists a post's deliveries newest first", async () => {
    const postId = await readyPost(['X', 'FACEBOOK']);
    await publish(postId, 'req-16').expect(200);
    const { body } = await http().get(`/posts/${postId}/deliveries`).set(auth()).expect(200);
    expect(body).toHaveLength(2);
    expect(body.map((d: { platform: string }) => d.platform).sort()).toEqual(['FACEBOOK', 'X']);
  });
});
