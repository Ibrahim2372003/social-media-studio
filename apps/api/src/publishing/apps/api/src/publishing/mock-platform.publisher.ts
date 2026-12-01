import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PublishOutcome, PublishRequest, SocialPublisher } from './publisher.js';

const DEFAULT_BASE_URL = 'http://localhost:4100';
const DEFAULT_TOKEN = 'dev-mock-token';

interface MockErrorBody {
  error?: { code?: string; message?: string; retryable?: boolean };
}

/** Parses a Retry-After header (delta seconds or HTTP date) into seconds. */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.floor(seconds);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, Math.round((date - now) / 1000));
  return null;
}

/**
 * SocialPublisher that talks to the mock platform (apps/mock-platform) over
 * HTTP, exactly the way a real platform adapter would. One instance per
 * target platform; they can share one mock server because the platform is
 * tracked on our own Delivery rows.
 *
 * Classification policy:
 * - 2xx with a post id -> PUBLISHED (200 means the platform deduplicated a
 *   retry by Idempotency-Key; same result, no new remote post).
 * - 429 -> RATE_LIMITED, honoring Retry-After.
 * - 5xx whose error body declares a temporary failure -> TRANSIENT_ERROR.
 * - Timeouts and other 5xx -> AMBIGUOUS: the platform may have stored the
 *   post, so the caller must reconcile instead of blindly republishing.
 * - Other 4xx -> PERMANENT_ERROR.
 */
@Injectable()
export class MockPlatformPublisher implements SocialPublisher {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(
    config: ConfigService,
    readonly platform: Platform,
  ) {
    this.baseUrl = (config.get<string>('MOCK_PLATFORM_BASE_URL') ?? DEFAULT_BASE_URL).replace(
      /\/$/,
      '',
    );
    this.token = config.get<string>('MOCK_PLATFORM_TOKEN') ?? DEFAULT_TOKEN;
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/posts`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          'idempotency-key': request.idempotencyKey,
        },
        body: JSON.stringify({ content: request.content }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // The abort reason is a DOMException, which is not an instanceof Error.
      const name = (error as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        return {
          kind: 'AMBIGUOUS',
          message: `Timed out after ${this.timeoutMs} ms waiting for the platform; the post may have been received.`,
          httpStatus: null,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        kind: 'TRANSIENT_ERROR',
        message: `Network error talking to the platform: ${message}`,
        httpStatus: null,
      };
    }

    const body = (await response.json().catch(() => null)) as
      (MockErrorBody & { id?: unknown }) | null;
    const code = body?.error?.code;
    const message = body?.error?.message ?? response.statusText;

    if (response.status === 200 || response.status === 201) {
      if (typeof body?.id === 'string' && body.id.length > 0) {
        return { kind: 'PUBLISHED', remoteId: body.id, httpStatus: response.status };
      }
      return {
        kind: 'AMBIGUOUS',
        message: 'The platform answered 2xx without a post id; outcome unknown.',
        httpStatus: response.status,
      };
    }
    if (response.status === 429) {
      return {
        kind: 'RATE_LIMITED',
        message,
        httpStatus: 429,
        retryAfterSeconds: parseRetryAfter(response.headers.get('retry-after')),
      };
    }
    if (code === 'AMBIGUOUS_OUTCOME') {
      return { kind: 'AMBIGUOUS', message, httpStatus: response.status };
    }
    if (response.status >= 500) {
      if (body?.error?.retryable === true) {
        return { kind: 'TRANSIENT_ERROR', message, httpStatus: response.status };
      }
      return { kind: 'AMBIGUOUS', message, httpStatus: response.status };
    }
    return { kind: 'PERMANENT_ERROR', message, httpStatus: response.status, errorCode: code };
  }
}
