import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { LinkedInPublisher } from './linkedin.publisher.js';
import { MockPlatformPublisher } from './mock-platform.publisher.js';
import { PublisherRegistry, SocialPublisher } from './publisher.js';
import { TelegramPublisher } from './telegram.publisher.js';

const MOCK_PLATFORMS: Platform[] = ['X', 'FACEBOOK', 'INSTAGRAM'];

/**
 * Telegram and LinkedIn are real destinations. They are never silently
 * replaced by the mock: without credentials their deliveries fail with a
 * clear permanent error. The other platforms stay on the mock adapter until
 * they get their own.
 */
export function buildPublisherRegistry(config: ConfigService): PublisherRegistry {
  const publishers = new Map<Platform, SocialPublisher>(
    MOCK_PLATFORMS.map((platform) => [platform, new MockPlatformPublisher(config, platform)]),
  );
  publishers.set('TELEGRAM', new TelegramPublisher(config));
  publishers.set('LINKEDIN', new LinkedInPublisher(config));
  return new PublisherRegistry(publishers);
}
