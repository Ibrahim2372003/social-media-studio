import { Platform } from '@prisma/client';

/** Injection token for the platform -> publisher registry. */
export const SOCIAL_PUBLISHERS = 'SOCIAL_PUBLISHERS';

/**
 * Where one delivery goes when the user connected their own account. Each
 * platform has its own shape: Telegram posts with the user's bot, LinkedIn
 * with the member token from the OAuth flow. A platform with a different shape
 * adds its own variant when it gets one.
 */
export type PublishTarget =
  | {
      platform: 'TELEGRAM';
      /** Token of the user's own bot. */
      botToken: string;
      /** Chat the bot posts to. */
      chatId: string;
    }
  | {
      platform: 'LINKEDIN';
      /** The member's own access token from the connect flow. */
      accessToken: string;
      /** `urn:li:person:<id>`; absent when the app cannot resolve the member. */
      authorUrn?: string;
    }
  | {
      platform: 'FACEBOOK';
      /** The Page the user picked, posted as the Page. */
      pageId: string;
      /** Page access token from `/me/accounts`; a secret. */
      pageAccessToken: string;
    };

/** One file that travels with the post, already uploaded to the media store. */
export interface PublishMedia {
  /** IMAGE or VIDEO; adapters that cannot carry a kind reject the delivery. */
  kind: 'IMAGE' | 'VIDEO';
  /** Public URL the adapter downloads the bytes from. */
  url: string;
  contentType?: string;
  filename?: string;
}

export interface PublishRequest {
  /** Full text of the pinned post version. */
  content: string;
  /**
   * Files attached to the post, in upload order. Adapters that support one
   * asset publish the first and say so in their docs; adapters that support
   * none reject the delivery instead of dropping the files silently.
   */
  media?: readonly PublishMedia[];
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
