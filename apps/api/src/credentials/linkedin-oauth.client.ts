import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LINKEDIN_DEFAULT_API_URL } from '../publishing/linkedin.publisher.js';

export const LINKEDIN_DEFAULT_OAUTH_URL = 'https://www.linkedin.com';
/** `w_member_social` is what the free "Share on LinkedIn" product grants. */
export const LINKEDIN_DEFAULT_SCOPES = 'w_member_social';

export interface LinkedInTokens {
  accessToken: string;
  /** Present only when the app may refresh; most self-serve apps never get one. */
  refreshToken?: string;
  /** Epoch milliseconds when the access token stops working, when LinkedIn says. */
  expiresAt?: number;
  /** Space-separated scopes LinkedIn actually granted. */
  scope?: string;
}

export interface LinkedInMember {
  /** `urn:li:person:<id>`, absent when the token carries no profile scope. */
  authorUrn?: string;
  /** Member name, for the connections screen. */
  name?: string;
}

interface TokenResponse {
  access_token?: unknown;
  expires_in?: unknown;
  refresh_token?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/**
 * The OAuth half of the LinkedIn integration: the consent URL, the
 * authorization-code exchange, the refresh grant, and the member behind a
 * token. The token itself is never logged and never appears in an error
 * message this class throws (docs/linkedin.md).
 */
@Injectable()
export class LinkedInOAuthClient {
  private readonly logger = new Logger(LinkedInOAuthClient.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly scopes: string;
  private readonly oauthUrl: string;
  private readonly apiUrl: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.clientId = (config.get<string>('LINKEDIN_CLIENT_ID') ?? '').trim();
    this.clientSecret = (config.get<string>('LINKEDIN_CLIENT_SECRET') ?? '').trim();
    this.redirectUri = (config.get<string>('LINKEDIN_REDIRECT_URI') ?? '').trim();
    this.scopes = (config.get<string>('LINKEDIN_OAUTH_SCOPES') ?? LINKEDIN_DEFAULT_SCOPES).trim();
    this.oauthUrl = (
      config.get<string>('LINKEDIN_OAUTH_BASE_URL') ?? LINKEDIN_DEFAULT_OAUTH_URL
    ).replace(/\/$/, '');
    this.apiUrl = (config.get<string>('LINKEDIN_API_BASE_URL') ?? LINKEDIN_DEFAULT_API_URL).replace(
      /\/$/,
      '',
    );
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  /** Environment variables that still have to be set before anyone can connect. */
  missingConfiguration(): string[] {
    const missing: string[] = [];
    if (!this.clientId) missing.push('LINKEDIN_CLIENT_ID');
    if (!this.clientSecret) missing.push('LINKEDIN_CLIENT_SECRET');
    if (!this.redirectUri) missing.push('LINKEDIN_REDIRECT_URI');
    return missing;
  }

  get configured(): boolean {
    return this.missingConfiguration().length === 0;
  }

  /** The consent screen the browser is sent to, carrying a signed state. */
  authorizeUrl(state: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      state,
      scope: this.scopes,
    });
    return `${this.oauthUrl}/oauth/v2/authorization?${params.toString()}`;
  }

  /** Trades the one-time code from the callback for a member token. */
  async exchangeCode(code: string): Promise<LinkedInTokens> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
  }

  /** Renews a token, when the app was issued a refresh token at all. */
  async refresh(refreshToken: string): Promise<LinkedInTokens> {
    return this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
  }

  /**
   * Who the token belongs to. `/v2/userinfo` needs the OpenID product and
   * `/v2/me` the legacy profile permission; an app that only added Share on
   * LinkedIn has neither, and then this returns nothing rather than failing
   * the connect. Publishing resolves the author later, or uses the stored URN.
   */
  async fetchMember(accessToken: string): Promise<LinkedInMember> {
    const userinfo = await this.get(accessToken, '/v2/userinfo');
    if (typeof userinfo?.sub === 'string' && userinfo.sub.length > 0) {
      return {
        authorUrn: `urn:li:person:${userinfo.sub}`,
        name: typeof userinfo.name === 'string' ? userinfo.name : undefined,
      };
    }
    const me = await this.get(accessToken, '/v2/me');
    if (typeof me?.id === 'string' && me.id.length > 0) {
      const name = [me.localizedFirstName, me.localizedLastName]
        .filter((part): part is string => typeof part === 'string' && part.length > 0)
        .join(' ');
      return { authorUrn: `urn:li:person:${me.id}`, name: name.length > 0 ? name : undefined };
    }
    this.logger.warn(
      'LinkedIn did not return a member for the new token; add "Sign In with LinkedIn using OpenID Connect" so the app can show the name.',
    );
    return {};
  }

  private async tokenRequest(form: Record<string, string>): Promise<LinkedInTokens> {
    let response: Response;
    try {
      response = await fetch(`${this.oauthUrl}/oauth/v2/accessToken`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BadRequestException(
        'Could not reach LinkedIn to finish the sign-in. Try connecting again.',
      );
    }
    const payload = (await response.json().catch(() => null)) as TokenResponse | null;
    if (!response.ok || typeof payload?.access_token !== 'string') {
      const detail =
        typeof payload?.error_description === 'string'
          ? payload.error_description
          : typeof payload?.error === 'string'
            ? payload.error
            : `HTTP ${response.status}`;
      this.logger.warn(`LinkedIn token request failed: ${detail}`);
      throw new BadRequestException(
        `LinkedIn did not complete the sign-in (${detail}). Try connecting again, and check the app's redirect URL.`,
      );
    }
    const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined;
    return {
      accessToken: payload.access_token,
      refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : undefined,
      expiresAt: expiresIn === undefined ? undefined : Date.now() + expiresIn * 1000,
      scope: typeof payload.scope === 'string' ? payload.scope : undefined,
    };
  }

  /** One optional profile read: a non-200 answer means "no member", not an error. */
  private async get(accessToken: string, path: string): Promise<Record<string, unknown> | null> {
    try {
      const response = await fetch(`${this.apiUrl}${path}`, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) return null;
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return body;
    } catch {
      return null;
    }
  }
}
