import { Queue } from 'bullmq';
import { DeliveryQueue } from './delivery-queue.js';
import { redisConnection } from './redis.js';
import { DELIVERY_QUEUE_NAME } from './worker-rules.js';

/**
 * BullMQ implementation. Finished jobs are removed immediately: the delivery
 * row, not Redis, is the record of what happened, and a lingering job with
 * the same id would block a legitimate new one.
 */
export class BullMqDeliveryQueue implements DeliveryQueue {
  private readonly queue: Queue;

  constructor(redisUrl: string) {
    this.queue = new Queue(DELIVERY_QUEUE_NAME, {
      connection: redisConnection(redisUrl),
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true, attempts: 1 },
    });
  }

  async enqueue(deliveryId: string, jobId: string, delayMs: number): Promise<void> {
    await this.queue.add('publish-delivery', { deliveryId }, { jobId, delay: delayMs });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
