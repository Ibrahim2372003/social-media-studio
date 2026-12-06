import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PublishMedia, PublishOutcome, PublishRequest, SocialPublisher } from './publisher.js';

export const LINKEDIN_DEFAULT_API_URL = 'https://api.linkedin.com';
/** Member posts accept up to 3000 characters (mirrors PLATFORM_CHAR_LIMITS). */
export const LINKEDIN_MAX_POST_LENGTH = 3000;

type LinkedInVisibility = 'PUBLIC' | 'CONNECTIONS';

/** Error codes that prove the request never reached LinkedIn. */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

type ShareMediaCategory = 'NONE' | 'IMAGE' | 'VIDEO';

interface UgcShareContent {
  shareCommentary: { text: string };
  shareMediaCategory: ShareMediaCategory;
  media?: { status: 'READY'; media: string; title?: { text: string } }[];
}

interface UgcPostBody {
  author: string;
  lifecycleState: 'PUBLISHED';
  specificContent: { 'com.linkedin.ugc.ShareContent': UgcShareContent };
  visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': LinkedInVisibility };
}

/** What a successful register-and-upload leaves behind. */
interface LinkedInAsset {
  urn: string;
  kind: 'IMAGE' | 'VIDEO';
}

/**
 * SocialPublisher for the LinkedIn Share API (`POST /v2/ugcPosts`), the free
 * "Share on LinkedIn" product. It publishes a member post with the access
 * token of one LinkedIn member, with one image or one video when the post
 * carries a file (the Images and Videos APIs: register, upload, attach).
 *
 * There is no shared LinkedIn identity. A delivery whose owner has not
 * connected their own account fails closed with LINKEDIN_NOT_CONNECTED instead
 * of borrowing a deployment-wide token: a borrowed token posts as whoever owns
 * it, which is a silent identity switch.
 *
 * LinkedIn has no idempotency key and a created share cannot be looked up by
 * a client supplied key, so the engine's "resend with the same key" cannot
 * deduplicate here. The classification therefore never guesses:
 * - 201 with an `X-RestLi-Id` header -> PUBLISHED, remote id is that share URN.
 * - 429 -> RATE_LIMITED, honoring the `Retry-After` header when present.
 * - 401 and 403 -> PERMANENT_ERROR (expired or revoked token, missing
 *   `w_member_social` scope). Renewing the token is a manual step, never a retry.
 * - 400, 404, 422 and other 4xx -> PERMANENT_ERROR (payload rejected).
 * - 5xx, timeouts and unclear network failures -> AMBIGUOUS, because the share
 *   may already exist. The delivery stops in RECONCILIATION_REQUIRED and a
 *   person checks the LinkedIn profile first.
 * - Failures that prove nothing was sent (connection refused, DNS) -> TRANSIENT_ERROR.
 *
 * The access token is a secret: it comes from configuration or from the
 * delivery's own target, and is removed from every message this adapter
 * returns.
 */
@Injectable()
export class LinkedInPublisher implements SocialPublisher {
  readonly platform: Platform = 'LINKEDIN';
  private readonly baseUrl: string;
  private readonly visibility: LinkedInVisibility;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.baseUrl = (
      config.get<string>('LINKEDIN_API_BASE_URL') ?? LINKEDIN_DEFAULT_API_URL
    ).replace(/\/$/, '');
    const visibility = config.get<string>('LINKEDIN_VISIBILITY') ?? 'PUBLIC';
    this.visibility = visibility === 'CONNECTIONS' ? 'CONNECTIONS' : 'PUBLIC';
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  /** LinkedIn publishes only with a member's own token, so it is always ready. */
  get configured(): boolean {
    return true;
  }

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    // Only the owner's own connected account publishes. No shared identity.
    const target = request.target?.platform === 'LINKEDIN' ? request.target : undefined;
    if (!target) {
      return {
        kind: 'PERMANENT_ERROR',
        message:
          'LinkedIn posts go out from the account you connected. Connect your LinkedIn account on the Connections page; this deployment does not publish through a shared LinkedIn identity.',
        httpStatus: 0,
        errorCode: 'LINKEDIN_NOT_CONNECTED',
      };
    }
    const token = target.accessToken;
    const text = request.content;
    if (text.trim().length === 0) {
      return {
        kind: 'PERMANENT_ERROR',
        message: 'LinkedIn does not accept an empty post.',
        httpStatus: 0,
        errorCode: 'EMPTY_POST',
      };
    }
    if (text.length > LINKEDIN_MAX_POST_LENGTH) {
      return {
        kind: 'PERMANENT_ERROR',
        message: `LinkedIn posts are limited to ${LINKEDIN_MAX_POST_LENGTH} characters; this one has ${text.length}.`,
        httpStatus: 0,
        errorCode: 'POST_TOO_LONG',
      };
    }

    const author = target.authorUrn ?? (await this.resolveAuthorUrn(token));
    if (typeof author !== 'string') {
      return author;
    }

    // One asset per post: ugcPosts carries a single media item, so the first
    // file wins and the rest stay on the post in the Studio.
    const file = request.media?.[0];
    let asset: LinkedInAsset | null = null;
    if (file) {
      const uploaded = await this.uploadMedia(token, author, file);
      if (!('urn' in uploaded)) return uploaded;
      asset = uploaded;
    }

    const shareContent: UgcShareContent = {
      shareCommentary: { text },
      shareMediaCategory: asset ? asset.kind : 'NONE',
      ...(asset
        ? {
            media: [
              {
                status: 'READY' as const,
                media: asset.urn,
                ...(file?.filename ? { title: { text: trimTitle(file.filename) } } : {}),
              },
            ],
          }
        : {}),
    };
    const body: UgcPostBody = {
      author,
      lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': shareContent },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': this.visibility },
    };

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v2/ugcPosts`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-restli-protocol-version': '2.0.0',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return this.networkOutcome(error, token);
    }

    const status = response.status;
    const detail = await this.errorDetail(response, token);

    if (status === 201) {
      const shareId = response.headers.get('x-restli-id');
      if (shareId) {
        return { kind: 'PUBLISHED', remoteId: shareId, httpStatus: status };
      }
      return {
        kind: 'AMBIGUOUS',
        message: 'LinkedIn answered 201 without an X-RestLi-Id header; outcome unknown.',
        httpStatus: status,
      };
    }
    if (status === 429) {
      return {
        kind: 'RATE_LIMITED',
        message: detail,
        httpStatus: 429,
        retryAfterSeconds: parseHeaderSeconds(response.headers.get('retry-after')),
      };
    }
    if (status === 401 || status === 403) {
      return {
        kind: 'PERMANENT_ERROR',
        message: `${detail} Renew the LinkedIn access token (see docs/linkedin.md); retrying cannot fix this.`,
        httpStatus: status,
        errorCode: `LINKEDIN_${status}`,
      };
    }
    if (status >= 500) {
      return { kind: 'AMBIGUOUS', message: detail, httpStatus: status };
    }
    return {
      kind: 'PERMANENT_ERROR',
      message: detail,
      httpStatus: status,
      errorCode: `LINKEDIN_${status}`,
    };
  }

  /**
   * The Images and Videos APIs in three steps: register an upload, send the
   * bytes to the URL LinkedIn hands back, then attach the returned asset URN
   * to the post. Nothing is published until the third step, so a failure here
   * can never leave a half-published post: 4xx is permanent, 5xx and network
   * errors are transient and safe to retry.
   */
  private async uploadMedia(
    token: string,
    author: string,
    file: PublishMedia,
  ): Promise<LinkedInAsset | PublishOutcome> {
    const kind = file.kind === 'VIDEO' ? 'VIDEO' : 'IMAGE';
    const recipe =
      kind === 'VIDEO'
        ? 'urn:li:digitalmediaRecipe:feedshare-video'
        : 'urn:li:digitalmediaRecipe:feedshare-image';

    let registered: Response;
    try {
      registered = await fetch(`${this.baseUrl}/v2/assets?action=registerUpload`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-restli-protocol-version': '2.0.0',
        },
        body: JSON.stringify({
          registerUploadRequest: {
            recipes: [recipe],
            owner: author,
            serviceRelationships: [
              { relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' },
            ],
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return this.networkOutcome(error, token);
    }
    if (!registered.ok) {
      return this.assetFailure(registered, token, 'register the upload');
    }
    const registration = (await registered.json().catch(() => null)) as {
      value?: {
        asset?: unknown;
        uploadMechanism?: Record<string, { uploadUrl?: unknown }>;
      };
    } | null;
    const assetUrn = registration?.value?.asset;
    const uploadUrl =
      registration?.value?.uploadMechanism?.[
        'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'
      ]?.uploadUrl;
    if (typeof assetUrn !== 'string' || typeof uploadUrl !== 'string') {
      return {
        kind: 'TRANSIENT_ERROR',
        message: 'LinkedIn answered the upload registration without an asset or upload URL.',
        httpStatus: registered.status,
      };
    }

    let bytes: ArrayBuffer;
    try {
      const source = await fetch(file.url, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!source.ok) {
        return {
          kind: 'TRANSIENT_ERROR',
          message: `Could not read the attached file (HTTP ${source.status}); nothing was sent.`,
          httpStatus: null,
        };
      }
      bytes = await source.arrayBuffer();
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : String(error), token);
      return {
        kind: 'TRANSIENT_ERROR',
        message: `Could not read the attached file (${detail}); nothing was sent.`,
        httpStatus: null,
      };
    }

    let uploaded: Response;
    try {
      uploaded = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': file.contentType ?? (kind === 'VIDEO' ? 'video/mp4' : 'image/jpeg'),
        },
        body: bytes,
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 30_000)),
      });
    } catch (error) {
      return this.networkOutcome(error, token);
    }
    if (!uploaded.ok) {
      return this.assetFailure(uploaded, token, 'upload the file');
    }
    return { urn: assetUrn, kind };
  }

  /** A failed registration or binary upload: nothing was published either way. */
  private async assetFailure(
    response: Response,
    token: string,
    action: string,
  ): Promise<PublishOutcome> {
    const detail = await this.errorDetail(response, token);
    const status = response.status;
    if (status === 429) {
      return {
        kind: 'RATE_LIMITED',
        message: detail,
        httpStatus: 429,
        retryAfterSeconds: parseHeaderSeconds(response.headers.get('retry-after')),
      };
    }
    if (status >= 500) {
      return {
        kind: 'TRANSIENT_ERROR',
        message: `LinkedIn could not ${action} (${status}): ${detail}. Nothing was published.`,
        httpStatus: status,
      };
    }
    return {
      kind: 'PERMANENT_ERROR',
      message: `LinkedIn refused to ${action} (${status}): ${detail}`,
      httpStatus: status,
      errorCode: `LINKEDIN_ASSET_${status}`,
    };
  }

  /**
   * The author is the member the token belongs to: `/v2/userinfo` (OpenID
   * Connect) first, then `/v2/me` for tokens that only carry the classic
   * `r_liteprofile` permission. It is never taken from deployment config, so a
   * post can only ever be authored by the account that connected.
   */
  private async resolveAuthorUrn(token: string): Promise<string | PublishOutcome> {
    for (const path of ['/v2/userinfo', '/v2/me'] as const) {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        return this.networkOutcome(error, token);
      }
      if (response.status === 200) {
        const body = (await response.json().catch(() => null)) as {
          sub?: unknown;
          id?: unknown;
        } | null;
        const memberId =
          typeof body?.sub === 'string' ? body.sub : typeof body?.id === 'string' ? body.id : null;
        if (memberId) return `urn:li:person:${memberId}`;
        return {
          kind: 'PERMANENT_ERROR',
          message: `LinkedIn ${path} answered without a member id; set LINKEDIN_AUTHOR_URN instead.`,
          httpStatus: 200,
          errorCode: 'AUTHOR_UNKNOWN',
        };
      }
      if (response.status === 401) {
        return {
          kind: 'PERMANENT_ERROR',
          message: 'LinkedIn rejected the access token; renew it (see docs/linkedin.md).',
          httpStatus: 401,
          errorCode: 'LINKEDIN_401',
        };
      }
      // 403 and other statuses: the scope for this endpoint may be missing, try the next one.
    }
    return {
      kind: 'PERMANENT_ERROR',
      message:
        'Could not resolve the LinkedIn member from the token; add the "Sign In with LinkedIn using OpenID Connect" product or set LINKEDIN_AUTHOR_URN.',
      httpStatus: 403,
      errorCode: 'AUTHOR_UNKNOWN',
    };
  }

  private networkOutcome(error: unknown, token: string): PublishOutcome {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return {
        kind: 'AMBIGUOUS',
        message: `Timed out after ${this.timeoutMs} ms waiting for LinkedIn; the post may have been published.`,
        httpStatus: null,
      };
    }
    const cause = (error as { cause?: { code?: string } } | null)?.cause;
    const detail = redact(error instanceof Error ? error.message : String(error), token);
    if (cause?.code && NOT_SENT_CODES.has(cause.code)) {
      return {
        kind: 'TRANSIENT_ERROR',
        message: `Could not reach LinkedIn (${cause.code}); nothing was sent.`,
        httpStatus: null,
      };
    }
    return {
      kind: 'AMBIGUOUS',
      message: `Network error talking to LinkedIn: ${detail}. The post may have been published.`,
      httpStatus: null,
    };
  }

  private async errorDetail(response: Response, token: string): Promise<string> {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const raw =
      typeof body?.message === 'string'
        ? body.message
        : (response.statusText ?? 'Unknown LinkedIn error');
    return redact(raw, token);
  }
}

/** LinkedIn shows the asset title; the stored filename is the honest one. */
function trimTitle(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').trim();
  return (base || filename).slice(0, 200);
}

function redact(value: string, token: string): string {
  return value.split(token).join('[redacted]');
}

function parseHeaderSeconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
}
