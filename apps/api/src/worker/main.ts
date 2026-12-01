import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { DELIVERY_QUEUE } from './worker-rules.js';
import { DeliveryQueue } from './delivery-queue.js';
import { WorkerModule } from './worker.module.js';
import { WorkerService } from './worker.service.js';

/** Worker process entrypoint: `npm run start:worker --workspace @studio/api`. */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const worker = app.get(WorkerService);
  const queue = app.get<DeliveryQueue>(DELIVERY_QUEUE);
  const logger = new Logger('Worker');

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.log(`${signal} received, shutting down`);
    await worker.stop();
    await queue.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await worker.start();
}

void bootstrap();
