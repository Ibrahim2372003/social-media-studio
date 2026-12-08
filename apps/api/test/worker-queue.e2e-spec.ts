import { Queue, Worker } from 'bullmq';
import { BullMqDeliveryQueue } from '../src/worker/bullmq-delivery-queue.js';
import { redisConnection } from '../src/worker/redis.js';
import { DELIVERY_QUEUE_NAME, jobIdFor } from '../src/worker/worker-rules.js';

/** Runs only when a Redis is available (CI provides one; locally set REDIS_URL). */
const describeRedis = process.env.REDIS_URL ? describe : describe.skip;

describeRedis('BullMQ delivery queue (Redis-backed)', () => {
  // Built in beforeAll, not at describe time: describe.skip still runs this
  // callback to collect the tests, and both constructors parse REDIS_URL, which
  // throws when it is unset (a clone with no Redis, which is how a reviewer
  // first runs the suite).
  let url: string;
  let queue: BullMqDeliveryQueue;
  let inspector: Queue;
  let worker: Worker | undefined;

  beforeAll(() => {
    url = process.env.REDIS_URL as string;
    queue = new BullMqDeliveryQueue(url);
    inspector = new Queue(DELIVERY_QUEUE_NAME, { connection: redisConnection(url) });
  });

  beforeEach(async () => {
    await inspector.obliterate({ force: true });
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  afterAll(async () => {
    await inspector.obliterate({ force: true });
    await inspector.close();
    await queue.close();
  });

  it('delivers a job carrying only the delivery id', async () => {
    const seen: unknown[] = [];
    const done = new Promise<void>((resolve) => {
      worker = new Worker(
        DELIVERY_QUEUE_NAME,
        async (job) => {
          seen.push(job.data);
          resolve();
        },
        { connection: redisConnection(url) },
      );
    });
    await queue.enqueue('d1', jobIdFor('d1', 0, null), 0);
    await done;
    expect(seen).toEqual([{ deliveryId: 'd1' }]);
  });

  it('keeps a delayed job waiting until its time', async () => {
    await queue.enqueue('d2', jobIdFor('d2', 1, new Date(Date.now() + 60_000)), 60_000);
    const delayed = await inspector.getDelayed();
    expect(delayed).toHaveLength(1);
    expect(delayed[0].opts.delay).toBe(60_000);
  });

  it('ignores a duplicate request for the same job id', async () => {
    const id = jobIdFor('d3', 0, null);
    await queue.enqueue('d3', id, 60_000);
    await queue.enqueue('d3', id, 60_000);
    await queue.enqueue('d3', id, 60_000);
    expect(await inspector.getJobCountByTypes('delayed', 'waiting')).toBe(1);
  });

  it('survives a worker restart: queued jobs are picked up by the next worker', async () => {
    await queue.enqueue('d4', jobIdFor('d4', 0, null), 1500);
    // No worker is running while the job is queued; a new one handles it.
    const seen: string[] = [];
    const done = new Promise<void>((resolve) => {
      worker = new Worker(
        DELIVERY_QUEUE_NAME,
        async (job) => {
          seen.push(job.data.deliveryId);
          resolve();
        },
        { connection: redisConnection(url) },
      );
    });
    await done;
    expect(seen).toEqual(['d4']);
  });
});
