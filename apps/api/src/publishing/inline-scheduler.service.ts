import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { DeliverySweepService } from './delivery-sweep.service.js';

/** How many due deliveries one tick may run, so a backlog never blocks the API. */
const BATCH = 10;

export interface InlineTickReport {
  scheduledDeliveries: number;
  recovered: number;
  ran: number;
}

/**
 * Runs the publishing engine inside the API process, for deployments that
 * cannot run the worker: Render's free plan has no background workers, and
 * the worker needs Redis.
 *
 * A tick does what the worker's sweep does, minus the queue. It calls the
 * same DeliverySweepService (due scheduled posts become deliveries, expired
 * leases are recovered) and then runs the due deliveries inline through the
 * shared DeliveryExecutor, so the state machine, retries and backoff are
 * exactly the worker's. The executor's atomic claim keeps a tick safe against
 * a concurrent `Publish now` request or a second instance.
 *
 * Off by default; set INLINE_SCHEDULER=1 to enable it. On a free instance the
 * service sleeps after 15 minutes without traffic, so a scheduled post is
 * published on the first tick after the instance wakes rather than exactly on
 * time. Use the worker when exact timing matters.
 */
@Injectable()
export class InlineSchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(InlineSchedulerService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: DeliveryExecutor,
    private readonly sweep: DeliverySweepService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('INLINE_SCHEDULER') === '1';
    this.intervalMs = config.get<number>('INLINE_SCHEDULER_INTERVAL_MS') ?? 60000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log(
        'inline scheduler off; set INLINE_SCHEDULER=1 to publish due posts in the API',
      );
      return;
    }
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    // Do not hold the process open for the timer alone.
    this.timer.unref?.();
    void this.tick();
    this.logger.log(`inline scheduler on, every ${this.intervalMs} ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One pass: sweep the database, then run what is due. Idempotent, so a
   * second call while one is running returns immediately.
   */
  async tick(now: Date = new Date()): Promise<InlineTickReport> {
    const idle: InlineTickReport = { scheduledDeliveries: 0, recovered: 0, ran: 0 };
    if (!this.enabled || this.running) return idle;
    this.running = true;
    try {
      const { scheduledDeliveries, recovered } = await this.sweep.sweepDatabase(now);
      const due = await this.prisma.delivery.findMany({
        where: {
          state: { in: ['PENDING', 'RETRY_WAITING'] },
          OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        },
        orderBy: { nextRetryAt: 'asc' },
        take: BATCH,
        select: { id: true },
      });
      let ran = 0;
      for (const delivery of due) {
        try {
          // respectSchedule keeps a delivery that is not due yet untouched;
          // the claim is atomic, so a racing request or instance does nothing.
          const view = await this.executor.claimAndRun(delivery.id, ['PENDING', 'RETRY_WAITING'], {
            respectSchedule: true,
          });
          if (view) ran += 1;
        } catch (error) {
          this.logger.error(
            `delivery ${delivery.id} failed: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
      if (scheduledDeliveries || recovered || ran) {
        this.logger.log(
          `inline sweep: ${scheduledDeliveries} scheduled, ${recovered} recovered, ${ran} ran`,
        );
      }
      return { scheduledDeliveries, recovered, ran };
    } catch (error) {
      // PostgreSQL may be briefly down; the next tick retries.
      this.logger.error(`inline sweep failed: ${error instanceof Error ? error.message : error}`);
      return idle;
    } finally {
      this.running = false;
    }
  }
}
