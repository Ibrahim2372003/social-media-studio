import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DeliveryEngineModule } from './delivery-engine.module.js';
import { DeliverySweepService } from './delivery-sweep.service.js';
import { InlineSchedulerService } from './inline-scheduler.service.js';
import { PublishingService } from './publishing.service.js';
import { DeliveriesController, PublishingController } from './publishing.controller.js';

@Module({
  imports: [AuthModule, DeliveryEngineModule],
  controllers: [PublishingController, DeliveriesController],
  // The sweep and the inline scheduler publish due posts in-process for hosts
  // that cannot run the worker (INLINE_SCHEDULER=1). Inert otherwise.
  providers: [PublishingService, DeliverySweepService, InlineSchedulerService],
})
export class PublishingModule {}
