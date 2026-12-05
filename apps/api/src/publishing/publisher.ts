import { Platform } from '@prisma/client';

/** Injection token for the platform -> publisher registry. */
export const SOCIAL_PUBLISHERS = 'SOCIAL_PUBLISHERS';

/**
 * Where one delivery goes when the user connected their own account. Only
 * Telegram has per-user credentials so far; a platform with a different shape
 * adds its own variant when it gets one.
 */
export interface PublishTarget {
  /** Token of the user's own bot. */
  botToken: string;
  /** Chat the bot posts to. */
  chatId: string;
}

export interface PublishRequest {
  /** Full text of the pinned post version. */
  content: string;
  /**
   * Stable key for one delivery. Retries and reconciliation resend the same
   * key, so the platform can deduplicate and a retry never creates a second
   * remote post.
   */
  idempotencyKey: string;
  /**
   * The user's own account for this platform. Absent means the delivery uses
   * the shared project account from configuration.
   */
  target?: PublishTarget;
}

/**
 * Normalized result of one publish call. The publishing module decides state
 * transitions from the kind alone; adapters must classify honestly and prefer
 * AMBIGUOUS over assuming failure when the platform may have stored the post.
 */
export type PublishOutcome =
  | { kind: 'PUBLISHED'; remoteId: string; httpStatus: number }
  | {
      kind: 'RATE_LIMITED';
      message: string;
      httpStatus: number;
      retryAfterSeconds: number | null;
    }
  | { kind: 'TRANSIENT_ERROR'; message: string; httpStatus: number | null }
  | { kind: 'PERMANENT_ERROR'; message: string; httpStatus: number; errorCode?: string }
  | { kind: 'AMBIGUOUS'; message: string; httpStatus: number | null };

/**
 * Platform-independent publishing contract (master plan section 9.1). The
 * first implementation is the deterministic mock adapter; real platform
 * adapters implement the same interface later.
 */
export interface SocialPublisher {
  readonly platform: Platform;
  publish(request: PublishRequest): Promise<PublishOutcome>;
}

/** Resolves the publisher responsible for one target platform. */
export class PublisherRegistry {
  constructor(private readonly publishers: ReadonlyMap<Platform, SocialPublisher>) {}

  forPlatform(platform: Platform): SocialPublisher {
    const publisher = this.publishers.get(platform);
    if (!publisher) {
      throw new Error(`No SocialPublisher is configured for platform ${platform}.`);
    }
    return publisher;
  }
}
