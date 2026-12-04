import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { validateEnv } from '../config/env.validation.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { DeliveryEngineModule } from '../publishing/delivery-engine.module.js';
import { DeliverySweepService } from '../publishing/delivery-sweep.service.js';
import { BullMqDeliveryQueue } from './bullmq-delivery-queue.js';
import { DeliveryRunner } from './delivery-runner.service.js';
import { DeliveryScheduler } from './delivery-scheduler.service.js';
import { WorkerService } from './worker.service.js';
import { DELIVERY_QUEUE } from './worker-rules.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    PrismaModule,
    DeliveryEngineModule,
  ],
  providers: [
    DeliveryRunner,
    DeliveryScheduler,
    DeliverySweepService,
    WorkerService,
    {
      provide: DELIVERY_QUEUE,
      inject: [ConfigService],
      useFactory: (config: ConfigService): BullMqDeliveryQueue => {
        const url = config.get<string>('REDIS_URL');
        if (!url) throw new Error('REDIS_URL is required to run the worker.');
        return new BullMqDeliveryQueue(url);
      },
    },
  ],
  exports: [DeliveryRunner, DeliveryScheduler, DeliverySweepService, WorkerService],
})
export class WorkerModule {}
