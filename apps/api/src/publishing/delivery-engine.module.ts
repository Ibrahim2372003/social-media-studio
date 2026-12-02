import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { MockPlatformPublisher } from './mock-platform.publisher.js';
import { PublisherRegistry, SocialPublisher, SOCIAL_PUBLISHERS } from './publisher.js';

const PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM'];

/**
 * The part of publishing both processes need: the platform registry and the
 * executor. The API imports it through PublishingModule, the worker directly.
 */
@Module({
  providers: [
    DeliveryExecutor,
    {
      provide: SOCIAL_PUBLISHERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): PublisherRegistry => {
        // Until real adapters exist, every platform is served by the mock
        // adapter; the platform is tracked on the Delivery itself.
        const publishers = new Map<Platform, SocialPublisher>(
          PLATFORMS.map((platform) => [platform, new MockPlatformPublisher(config, platform)]),
        );
        return new PublisherRegistry(publishers);
      },
    },
  ],
  exports: [DeliveryExecutor, SOCIAL_PUBLISHERS],
})
export class DeliveryEngineModule {}
