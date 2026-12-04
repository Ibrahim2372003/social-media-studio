import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliverySweepService } from '../publishing/delivery-sweep.service.js';
import { DeliveryQueue } from './delivery-queue.js';
import { DELIVERY_QUEUE, delayUntil, jobIdFor } from './worker-rules.js';

export interface SweepReport {
  scheduledDeliveries: number;
  recovered: number;
  enqueued: number;
}

const BATCH = 200;

/**
 * The worker's periodic sweep over PostgreSQL. The database half (due posts,
 * crash recovery) lives in DeliverySweepService so the API can reuse it
 * without Redis; this class adds the queue half.
 *
 * Every step is idempotent, so running it twice, or from two workers, is
 * harmless. This is what makes the queue disposable: whatever Redis forgot,
 * the next sweep re-enqueues.
 */
@Injectable()
export class DeliveryScheduler {
  private readonly lookaheadMs: number;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_QUEUE) private readonly queue: DeliveryQueue,
    private readonly database: DeliverySweepService,
    config: ConfigService,
  ) {
    // Anything due before the next sweep gets a delayed job now.
    this.lookaheadMs = config.get<number>('WORKER_SWEEP_INTERVAL_MS') ?? 15000;
  }

  async sweep(now: Date = new Date()): Promise<SweepReport> {
    const { scheduledDeliveries, recovered } = await this.database.sweepDatabase(now);
    const enqueued = await this.enqueueDueDeliveries(now);
    return { scheduledDeliveries, recovered, enqueued };
  }

  /** See DeliverySweepService.createDueScheduledDeliveries. */
  async createDueScheduledDeliveries(now: Date): Promise<number> {
    return this.database.createDueScheduledDeliveries(now);
  }

  /** See DeliverySweepService.recoverExpiredLeases. */
  async recoverExpiredLeases(now: Date): Promise<number> {
    return this.database.recoverExpiredLeases(now);
  }

  async enqueueDueDeliveries(now: Date): Promise<number> {
    const horizon = new Date(now.getTime() + this.lookaheadMs);
    const due = await this.prisma.delivery.findMany({
      where: {
        state: { in: ['PENDING', 'RETRY_WAITING'] },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: horizon } }],
      },
      orderBy: { nextRetryAt: 'asc' },
      take: BATCH,
      include: { _count: { select: { attempts: true } } },
    });
    for (const delivery of due) {
      await this.queue.enqueue(
        delivery.id,
        jobIdFor(delivery.id, delivery._count.attempts, delivery.nextRetryAt),
        delayUntil(delivery.nextRetryAt, now),
      );
    }
    return due.length;
  }
}
