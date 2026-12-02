import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { MockPlatformPublisher } from './mock-platform.publisher.js';
import { PublisherRegistry, SocialPublisher } from './publisher.js';
import { TelegramPublisher } from './telegram.publisher.js';

const MOCK_PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM'];

/**
 * Telegram is the first real destination. It is never silently replaced by
 * the mock: without credentials its deliveries fail with a clear permanent
 * error. The other platforms stay on the mock adapter until they get their own.
 */
export function buildPublisherRegistry(config: ConfigService): PublisherRegistry {
  const publishers = new Map<Platform, SocialPublisher>(
    MOCK_PLATFORMS.map((platform) => [platform, new MockPlatformPublisher(config, platform)]),
  );
  publishers.set('TELEGRAM', new TelegramPublisher(config));
  return new PublisherRegistry(publishers);
}
