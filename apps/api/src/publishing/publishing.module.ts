import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DeliveryEngineModule } from './delivery-engine.module.js';
import { PublishingService } from './publishing.service.js';
import { DeliveriesController, PublishingController } from './publishing.controller.js';

@Module({
  imports: [AuthModule, DeliveryEngineModule],
  controllers: [PublishingController, DeliveriesController],
  providers: [PublishingService],
})
export class PublishingModule {}
