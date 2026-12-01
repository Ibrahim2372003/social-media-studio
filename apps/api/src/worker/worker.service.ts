import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker } from 'bullmq';
import { DeliveryRunner } from './delivery-runner.service.js';
import { DeliveryScheduler } from './delivery-scheduler.service.js';
import { redisConnection } from './redis.js';
import { DELIVERY_QUEUE_NAME } from './worker-rules.js';

/**
 * Owns the BullMQ Worker and the sweep timer. Started explicitly by the
 * worker entrypoint (never on module init), so tests drive the runner and
 * scheduler directly and only the queue integration test starts this.
 */
@Injectable()
export class WorkerService {
  private readonly logger = new Logger(WorkerService.name);
  private worker?: Worker;
  private timer?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    private readonly config: ConfigService,
    private readonly runner: DeliveryRunner,
    private readonly scheduler: DeliveryScheduler,
  ) {}

  async start(): Promise<void> {
    const redisUrl = this.config.get<string>('REDIS_URL');
    if (!redisUrl) throw new Error('REDIS_URL is required to run the worker.');
    this.worker = new Worker(
      DELIVERY_QUEUE_NAME,
      async (job) => {
        const result = await this.runner.process(String(job.data.deliveryId));
        return result;
      },
      {
        connection: redisConnection(redisUrl),
        concurrency: this.config.get<number>('WORKER_CONCURRENCY') ?? 5,
      },
    );
    this.worker.on('failed', (job, error) => {
      // The delivery row stays the record; an expired lease triggers recovery.
      this.logger.error(`job ${job?.id} failed: ${error.message}`);
    });
    this.worker.on('error', (error) => this.logger.error(`worker error: ${error.message}`));

    // First sweep right away: this is the restart recovery path.
    await this.sweepOnce();
    this.timer = setInterval(
      () => void this.sweepOnce(),
      this.config.get<number>('WORKER_SWEEP_INTERVAL_MS') ?? 15000,
    );
    this.logger.log('worker started');
  }

  async sweepOnce(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const report = await this.scheduler.sweep();
      if (report.scheduledDeliveries || report.recovered || report.enqueued) {
        this.logger.log(
          `sweep: ${report.scheduledDeliveries} scheduled, ${report.recovered} recovered, ${report.enqueued} enqueued`,
        );
      }
    } catch (error) {
      // Redis or PostgreSQL may be briefly down; the next sweep retries.
      this.logger.error(`sweep failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.sweeping = false;
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.worker?.close();
  }
}
