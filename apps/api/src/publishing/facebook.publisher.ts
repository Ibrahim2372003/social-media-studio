import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PublishOutcome, PublishRequest, SocialPublisher } from './publisher.js';

export const FACEBOOK_DEFAULT_GRAPH_URL = 'https://graph.facebook.com';
export const FACEBOOK_DEFAULT_GRAPH_VERSION = 'v27.0';
/** Page posts accept a long body; this mirrors PLATFORM_CHAR_LIMITS. */
export const FACEBOOK_MAX_POST_LENGTH = 63206;

/** Error codes that prove the request never reached Facebook. */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
/** Graph error codes that mean "slow down", not "your request is wrong". */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
/** Graph error codes that mean the token or the permission is gone for good. */
const PERMANENT_CODES = new Set([10, 190, 200, 294]);

interface GraphErrorBody {
  error?: {
    message?: unknown;
    type?: unknown;
    code?: unknown;
    error_subcode?: unknown;
  };
}

/**
 * SocialPublisher for a Facebook Page (`POST /{page-id}/feed`), posting with
 * the Page access token the connect flow collected from `/me/accounts`.
 *
 * The post is attributed to the Page, not to the person who connected it,
 * which is the point of the integration: the Studio publishes the Page's own
 * posts as the Page.
 *
 * Facebook has no client-supplied idempotency key, so a retry cannot be
 * deduplicated by the platform. The classification therefore never guesses:
 * - 200 with a post id -> PUBLISHED, remote id is `<page-id>_<post-id>`.
 * - 429, or a Graph rate-limit code -> RATE_LIMITED.
 * - 401/403, or the token/permission codes 10, 190, 200 and 294 ->
 *   PERMANENT_ERROR: reconnecting the account is a manual step, not a retry.
 * - Other 4xx -> PERMANENT_ERROR (the Page rejected the post).
 * - 5xx, timeouts and unclear network failures -> AMBIGUOUS, because the post
 *   may exist; the delivery stops in RECONCILIATION_REQUIRED for a person to
 *   check the Page first.
 * - Failures that prove nothing was sent (connection refused, DNS) ->
 *   TRANSIENT_ERROR.
 *
 * The Page token is a secret: it comes from the delivery's own target and is
 * removed from every message this adapter returns.
 */
@Injectable()
export class FacebookPublisher implements SocialPublisher {
  readonly platform: Platform = 'FACEBOOK';
  private readonly graphUrl: string;
  private readonly version: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.graphUrl = (
      config.get<string>('FACEBOOK_GRAPH_BASE_URL') ?? FACEBOOK_DEFAULT_GRAPH_URL
    ).replace(/\/$/, '');
    this.version = (
      config.get<string>('FACEBOOK_GRAPH_VERSION') ?? FACEBOOK_DEFAULT_GRAPH_VERSION
    ).trim();
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    const own = request.target?.platform === 'FACEBOOK' ? request.target : undefined;
    if (!own) {
      return {
        kind: 'PERMANENT_ERROR',
        message:
          'Facebook is not connected: connect an account and pick the Page to post as (see docs/facebook.md).',
        httpStatus: 0,
        errorCode: 'NOT_CONFIGURED',
      };
    }
    const text = request.content;
    if (text.trim().length === 0) {
      return {
        kind: 'PERMANENT_ERROR',
        message: 'Facebook does not accept an empty post.',
        httpStatus: 0,
        errorCode: 'EMPTY_POST',
      };
    }
    if (text.length > FACEBOOK_MAX_POST_LENGTH) {
      return {
        kind: 'PERMANENT_ERROR',
        message: `Facebook posts are limited to ${FACEBOOK_MAX_POST_LENGTH} characters; this one has ${text.length}.`,
        httpStatus: 0,
        errorCode: 'POST_TOO_LONG',
      };
    }

    const body = new URLSearchParams({ message: text, access_token: own.pageAccessToken });
    let response: Response;
    try {
      response = await fetch(`${this.graphUrl}/${this.version}/${own.pageId}/feed`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return this.networkOutcome(error, own.pageAccessToken);
    }

    const status = response.status;
    const payload = (await response.json().catch(() => null)) as
      (GraphErrorBody & { id?: unknown }) | null;
    const detail = this.errorDetail(payload, own.pageAccessToken, response.statusText);
    const code = typeof payload?.error?.code === 'number' ? payload.error.code : null;

    if (status >= 200 && status < 300) {
      if (typeof payload?.id === 'string' && payload.id.length > 0) {
        return { kind: 'PUBLISHED', remoteId: payload.id, httpStatus: status };
      }
      return {
        kind: 'AMBIGUOUS',
        message: 'Facebook answered without a post id; outcome unknown.',
        httpStatus: status,
      };
    }
    if (status === 429 || (code !== null && RATE_LIMIT_CODES.has(code))) {
      return {
        kind: 'RATE_LIMITED',
        message: detail,
        httpStatus: status,
        retryAfterSeconds: parseHeaderSeconds(response.headers.get('retry-after')),
      };
    }
    if (status === 401 || status === 403 || (code !== null && PERMANENT_CODES.has(code))) {
      return {
        kind: 'PERMANENT_ERROR',
        message: `${detail} Reconnect Facebook and pick the Page again (see docs/facebook.md); retrying cannot fix this.`,
        httpStatus: status,
        errorCode: `FACEBOOK_${code ?? status}`,
      };
    }
    if (status >= 500) {
      return { kind: 'AMBIGUOUS', message: detail, httpStatus: status };
    }
    return {
      kind: 'PERMANENT_ERROR',
      message: detail,
      httpStatus: status,
      errorCode: `FACEBOOK_${code ?? status}`,
    };
  }

  private networkOutcome(error: unknown, token: string): PublishOutcome {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return {
        kind: 'AMBIGUOUS',
        message: `Timed out after ${this.timeoutMs} ms waiting for Facebook; the post may have been published.`,
        httpStatus: null,
      };
    }
    const cause = (error as { cause?: { code?: string } } | null)?.cause;
    const detail = redact(error instanceof Error ? error.message : String(error), token);
    if (cause?.code && NOT_SENT_CODES.has(cause.code)) {
      return {
        kind: 'TRANSIENT_ERROR',
        message: `Could not reach Facebook (${cause.code}); nothing was sent.`,
        httpStatus: null,
      };
    }
    return {
      kind: 'AMBIGUOUS',
      message: `Network error talking to Facebook: ${detail}. The post may have been published.`,
      httpStatus: null,
    };
  }

  private errorDetail(
    payload: (GraphErrorBody & { id?: unknown }) | null,
    token: string,
    statusText: string,
  ): string {
    const message = payload?.error?.message;
    const raw =
      typeof message === 'string' && message.length > 0
        ? message
        : (statusText ?? 'Unknown Facebook error');
    return redact(raw, token);
  }
}

function redact(value: string, token: string): string {
  return value.split(token).join('[redacted]');
}

function parseHeaderSeconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
}
