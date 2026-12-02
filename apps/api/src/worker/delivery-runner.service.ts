import { Injectable, Inject, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliveryExecutor } from '../publishing/delivery-executor.service.js';
import { DeliveryQueue } from './delivery-queue.js';
import { DELIVERY_QUEUE, delayUntil, jobIdFor } from './worker-rules.js';

export type ProcessResult = 'ran' | 'deferred' | 'skipped' | 'missing';

/**
 * Handles one delivery job. Safe against duplicate jobs: the atomic claim in
 * the executor lets exactly one of any number of identical jobs run, and the
 * rest see a delivery that is no longer waiting and return 'skipped'.
 */
@Injectable()
export class DeliveryRunner {
  private readonly logger = new Logger(DeliveryRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: DeliveryExecutor,
    @Inject(DELIVERY_QUEUE) private readonly queue: DeliveryQueue,
  ) {}

  async process(deliveryId: string, now: Date = new Date()): Promise<ProcessResult> {
    const result = await this.executor.claimAndRun(deliveryId, ['PENDING', 'RETRY_WAITING'], {
      respectSchedule: true,
    });
    if (result) return 'ran';

    const delivery = await this.prisma.delivery.findUnique({ where: { id: deliveryId } });
    if (!delivery) return 'missing';
    const waiting = delivery.state === 'PENDING' || delivery.state === 'RETRY_WAITING';
    if (waiting && delivery.nextRetryAt && delivery.nextRetryAt.getTime() > now.getTime()) {
      // The job fired before the delivery is due (clock skew, early wake):
      // put it back for the right time instead of publishing early.
      const attempts = await this.prisma.publishAttempt.count({ where: { deliveryId } });
      await this.queue.enqueue(
        deliveryId,
        jobIdFor(deliveryId, attempts, delivery.nextRetryAt),
        delayUntil(delivery.nextRetryAt, now),
      );
      this.logger.warn(`delivery ${deliveryId} was not due yet; re-queued`);
      return 'deferred';
    }
    return 'skipped';
  }
}
