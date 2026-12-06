import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const FACEBOOK_DEFAULT_OAUTH_URL = 'https://www.facebook.com';
export const FACEBOOK_DEFAULT_GRAPH_URL = 'https://graph.facebook.com';
/** Graph API version this adapter is written against. */
export const FACEBOOK_DEFAULT_GRAPH_VERSION = 'v27.0';
/**
  * `pages_show_list` lists the Pages the member manages, `pages_manage_posts`
  * publishes as the Page, and `pages_read_engagement` is what Meta asks for
  * alongside it when reading the Page's own content.
  */
export const FACEBOOK_DEFAULT_SCOPES = 'pages_show_list,pages_manage_posts,pages_read_engagement';

export interface FacebookTokens {
   accessToken: string;
   /** Epoch milliseconds when the token stops working, when Meta says. */
   expiresAt?: number;
}

export interface FacebookMember {
   id?: string;
   name?: string;
}

/** One Page the member administers, with the Page token that posts as it. */
export interface FacebookPage {
   id: string;
   name: string;
   /** Page access token. A secret: stored sealed, never returned to a client. */
   accessToken: string;
   tasks?: string[];
}

interface TokenResponse {
   access_token?: unknown;
   expires_in?: unknown;
   error?: unknown;
}

interface GraphError {
   message?: unknown;
   type?: unknown;
   code?: unknown;
}

/**
  * The OAuth half of the Facebook integration: the consent dialog, the
  * authorization-code exchange, the long-lived token swap, the member behind a
  * token, and the Pages that member administers.
  *
  * Two app shapes are supported. A classic "Facebook Login" app is asked for
  * scopes. A "Facebook Login for Business" app is asked for a configuration id
  * instead, which is what Meta's newer app types use; set
  * `FACEBOOK_LOGIN_CONFIG_ID` and the dialog carries that instead.
  *
  * Tokens are secrets: they are never logged and never appear in an error this
  * class throws (docs/facebook.md).
  */
@Injectable()
export class FacebookOAuthClient {
   private readonly logger = new Logger(FacebookOAuthClient.name);
   private readonly appId: string;
   private readonly appSecret: string;
   private readonly redirectUri: string;
   private readonly scopes: string;
   private readonly configId: string;
   private readonly oauthUrl: string;
   private readonly graphUrl: string;
   private readonly version: string;
   private readonly timeoutMs: number;

   constructor(config: ConfigService) {
     // META_APP_ID / META_APP_SECRET are the names the deployment uses; the
     // FACEBOOK_* spellings stay as aliases so either pair works.
     this.appId = firstValue(config, 'META_APP_ID', 'FACEBOOK_APP_ID');
     this.appSecret = firstValue(config, 'META_APP_SECRET', 'FACEBOOK_APP_SECRET');
     // With only the id and secret set, the redirect is derived from the host
     // the API is served on (Render sets RENDER_EXTERNAL_URL), so connecting
     // works without a third variable.
     this.redirectUri = firstValue(config, 'FACEBOOK_REDIRECT_URI') || defaultRedirectUri(config);
     this.scopes = (config.get<string>('FACEBOOK_OAUTH_SCOPES') ?? FACEBOOK_DEFAULT_SCOPES).trim();
     this.configId = (config.get<string>('FACEBOOK_LOGIN_CONFIG_ID') ?? '').trim();
     this.oauthUrl = (
       config.get<string>('FACEBOOK_OAUTH_BASE_URL') ?? FACEBOOK_DEFAULT_OAUTH_URL
     ).replace(/\/$/, '');
     this.graphUrl = (
       config.get<string>('FACEBOOK_GRAPH_BASE_URL') ?? FACEBOOK_DEFAULT_GRAPH_URL
     ).replace(/\/$/, '');
     this.version = (
       config.get<string>('FACEBOOK_GRAPH_VERSION') ?? FACEBOOK_DEFAULT_GRAPH_VERSION
     ).trim();
     this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
   }

   /** Environment variables that still have to be set before anyone can connect. */
   missingConfiguration(): string[] {
     const missing: string[] = [];
     if (!this.appId) missing.push('META_APP_ID (or FACEBOOK_APP_ID)');
     if (!this.appSecret) missing.push('META_APP_SECRET (or FACEBOOK_APP_SECRET)');
     if (!this.redirectUri) {
       missing.push('FACEBOOK_REDIRECT_URI (or RENDER_EXTERNAL_URL to derive it)');
     }
     return missing;
   }

   get configured(): boolean {
     return this.missingConfiguration().length === 0;
   }

   /** The consent dialog the browser is sent to, carrying a signed state. */
   authorizeUrl(state: string): string {
     const params = new URLSearchParams({
       client_id: this.appId,
       redirect_uri: this.redirectUri,
       state,
       response_type: 'code',
     });
     // A Login for Business app is configured by id; a classic app by scopes.
     if (this.configId) {
       params.set('config_id', this.configId);
     } else {
       params.set('scope', this.scopes);
     }
     return `${this.oauthUrl}/${this.version}/dialog/oauth?${params.toString()}`;
   }

   /** Trades the one-time code from the callback for a member token. */
   async exchangeCode(code: string): Promise<FacebookTokens> {
     const params = new URLSearchParams({
       client_id: this.appId,
       client_secret: this.appSecret,
       redirect_uri: this.redirectUri,
       code,
     });
     return this.readToken(await this.get(`/oauth/access_token?${params.toString()}`));
   }

   /**
    * Swaps a short-lived member token for the long-lived one. Facebook tokens
    * from the dialog last about an hour; this is what makes a connection last
    * weeks instead.
    */
   async exchangeForLongLived(shortToken: string): Promise<FacebookTokens> {
     const params = new URLSearchParams({
       grant_type: 'fb_exchange_token',
       client_id: this.appId,
       client_secret: this.appSecret,
       fb_exchange_token: shortToken,
     });
     return this.readToken(await this.get(`/oauth/access_token?${params.toString()}`));
   }

   /** Who the token belongs to. Absent fields are not an error. */
   async fetchMember(accessToken: string): Promise<FacebookMember> {
     const body = await this.get('/me?fields=id,name', accessToken);
     if (!body || typeof body !== 'object') return {};
     const id = typeof body.id === 'string' ? body.id : undefined;
     const name = typeof body.name === 'string' ? body.name : undefined;
     return { ...(id ? { id } : {}), ...(name ? { name } : {}) };
   }

   /**
    * The Pages the member administers, each with its own Page token. Meta
    * returns Page tokens inside the member's `/me/accounts` edge, which is why
    * this call needs the member token rather than a Page one.
    */
   async fetchPages(accessToken: string): Promise<FacebookPage[]> {
     const body = await this.get(
       '/me/accounts?fields=id,name,access_token,tasks&limit=100',
       accessToken,
     );
     const data = Array.isArray(body?.data) ? body.data : [];
     const pages: FacebookPage[] = [];
     for (const entry of data) {
       if (typeof entry !== 'object' || entry === null) continue;
       const record = entry as Record<string, unknown>;
       if (typeof record.id !== 'string' || typeof record.access_token !== 'string') continue;
       pages.push({
         id: record.id,
         name: typeof record.name === 'string' ? record.name : record.id,
         accessToken: record.access_token,
         ...(Array.isArray(record.tasks)
           ? { tasks: record.tasks.filter((task): task is string => typeof task === 'string') }
           : {}),
       });
     }
     return pages;
   }

   private readToken(body: Record<string, unknown> | null): FacebookTokens {
     const payload = body as TokenResponse | null;
     if (!payload || typeof payload.access_token !== 'string') {
       const detail = this.describe(payload?.error);
       this.logger.warn(`Facebook token request failed: ${detail}`);
       throw new BadRequestException(
         `Facebook did not complete the sign-in (${detail}). Try connecting again, and check the app's redirect URL.`,
       );
     }
     const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined;
     return {
       accessToken: payload.access_token,
       ...(expiresIn === undefined ? {} : { expiresAt: Date.now() + expiresIn * 1000 }),
     };
   }

   /** One Graph read. A non-200 answer throws with Meta's own message. */
   private async get(path: string, accessToken?: string): Promise<Record<string, unknown> | null> {
     const url = new URL(`${this.graphUrl}/${this.version}${path}`);
     if (accessToken) url.searchParams.set('access_token', accessToken);
     let response: Response;
     try {
       response = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) });
     } catch {
       throw new BadRequestException(
         'Could not reach Facebook to finish the sign-in. Try connecting again.',
       );
     }
     const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
     if (!response.ok) {
       const detail = this.describe(body?.error) || `HTTP ${response.status}`;
       this.logger.warn(`Facebook Graph request ${path.split('?')[0]} failed: ${detail}`);
       throw new BadRequestException(
         `Facebook answered with an error (${detail}). Try connecting again.`,
       );
     }
     return body;
   }

   /** Meta's error object, as a short line with no token in it. */
   private describe(error: unknown): string {
     if (typeof error !== 'object' || error === null) return '';
     const record = error as GraphError;
     const message = typeof record.message === 'string' ? record.message : '';
     const type = typeof record.type === 'string' ? record.type : '';
     const code = typeof record.code === 'number' ? ` (code ${record.code})` : '';
     if (message.length === 0) return '';
     return `${message}${type ? ` [${type}]` : ''}${code}`;
   }
}

/** The first non-empty value among the given names. */
function firstValue(config: ConfigService, ...names: string[]): string {
   for (const name of names) {
     const value = (config.get<string>(name) ?? '').trim();
     if (value.length > 0) return value;
   }
   return '';
}

/**
  * The callback URL when the deployment did not name one: the host the API is
  * served on plus the route the controller exposes.
  */
function defaultRedirectUri(config: ConfigService): string {
   const base = firstValue(config, 'RENDER_EXTERNAL_URL', 'PUBLIC_API_URL').replace(/\/+$/, '');
   return base.length > 0 ? `${base}/platform-accounts/facebook/callback` : '';
}
