import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { AuthModule } from '../auth/auth.module.js';
import { MockPlatformPublisher } from './mock-platform.publisher.js';
import { PublisherRegistry, SocialPublisher, SOCIAL_PUBLISHERS } from './publisher.js';
import { PublishingService } from './publishing.service.js';
import { DeliveriesController, PublishingController } from './publishing.controller.js';

const PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM'];

@Module({
  imports: [AuthModule],
  controllers: [PublishingController, DeliveriesController],
  providers: [
    PublishingService,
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
})
export class PublishingModule {}
