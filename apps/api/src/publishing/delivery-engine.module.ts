import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { PublisherRegistry, SOCIAL_PUBLISHERS } from './publisher.js';
import { buildPublisherRegistry } from './publisher-registry.factory.js';

/**
 * The part of publishing both processes need: the platform registry and the
 * executor. The API imports it through PublishingModule, the worker directly.
 */
@Module({
  imports: [CredentialsModule],
  providers: [
    DeliveryExecutor,
    {
      provide: SOCIAL_PUBLISHERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): PublisherRegistry => buildPublisherRegistry(config),
    },
  ],
  exports: [DeliveryExecutor, SOCIAL_PUBLISHERS],
})
export class DeliveryEngineModule {}
