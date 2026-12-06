import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { deriveCredentialKey, openSecret, sealSecret } from './secret-box.js';
import type { PublishTarget } from '../publishing/publisher.js';
import { TelegramAccountClient } from './telegram-account.client.js';
import {
  LinkedInOAuthClient,
  type LinkedInMember,
  type LinkedInTokens,
} from './linkedin-oauth.client.js';
import { createState, readState } from './linkedin-state.js';
import {
  FacebookOAuthClient,
  type FacebookPage,
  type FacebookTokens,
} from './facebook-oauth.client.js';

/** How long before expiry a LinkedIn token is renewed on the way out. */
const LINKEDIN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** What one user's LinkedIn connection is, sealed as one secret. */
interface LinkedInTokenPayload {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds; absent when LinkedIn did not say. */
  expiresAt?: number;
  /** `urn:li:person:<id>`, absent when the token carries no profile scope. */
  authorUrn?: string;
  name?: string;
}

/** One Page the member administers, as stored inside the sealed secret. */
interface FacebookPageToken {
  id: string;
  name: string;
  /** Page access token; sealed with the rest and never returned. */
  accessToken: string;
}

/** What one user's Facebook connection is, sealed as one secret. */
interface FacebookTokenPayload {
  /** Long-lived member token; the Page tokens are what publishing uses. */
  accessToken: string;
  /** Epoch milliseconds; absent when Meta did not say. */
  expiresAt?: number;
  memberId?: string;
  memberName?: string;
  /** Every Page the member administers, with its own token. */
  pages: FacebookPageToken[];
  /** The Page the user picked to publish as. */
  selectedPageId?: string;
}

/** What the connections screen may see. Never includes the secret. */
export interface PlatformAccountView {
  platform: Platform;
  /** The account, for display: "@studio_bot". */
  label: string | null;
  /** Where posts go: chat id or handle. */
  targetId: string | null;
  /** Human name of the destination, e.g. the channel title. */
  targetLabel: string | null;
  status: string;
  createdAt: Date;
}

/**
 * Per-user platform credentials: encrypted at rest, resolved for one delivery,
 * and never returned to a client. A user with no account for a platform falls
 * back to the shared project account (docs/credentials.md).
 */
@Injectable()
export class CredentialsService {
  private readonly logger = new Logger(CredentialsService.name);
  private readonly key: Buffer;

  private readonly linkedin: LinkedInOAuthClient;
  private readonly facebook: FacebookOAuthClient;
  /** Signs the OAuth `state`; never leaves the process. */
  private readonly stateSecret: string;
  /** Dashboard origin the browser returns to after the LinkedIn callback. */
  private readonly webAppUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramAccountClient,
    linkedin: LinkedInOAuthClient,
    facebook: FacebookOAuthClient,
    config: ConfigService,
  ) {
    const material =
      config.get<string>('CREDENTIAL_ENCRYPTION_KEY') || config.get<string>('JWT_ACCESS_SECRET');
    if (!material) {
      throw new Error(
        'Set CREDENTIAL_ENCRYPTION_KEY (or JWT_ACCESS_SECRET) so platform credentials can be encrypted.',
      );
    }
    this.key = deriveCredentialKey(material);
    this.linkedin = linkedin;
    this.facebook = facebook;
    this.stateSecret = config.get<string>('JWT_ACCESS_SECRET') || material;
    const configuredWeb = (config.get<string>('WEB_APP_URL') ?? '').trim();
    const firstOrigin = (config.get<string>('CORS_ORIGIN') ?? '')
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .find((origin) => origin.length > 0);
    this.webAppUrl = (configuredWeb || firstOrigin || 'http://localhost:5173').replace(/\/+$/, '');
  }

  async list(userId: string): Promise<PlatformAccountView[]> {
    const accounts = await this.prisma.platformAccount.findMany({
      where: { userId },
      orderBy: { platform: 'asc' },
    });
    return accounts.map((account) => ({
      platform: account.platform,
      label: account.label,
      targetId: account.targetId,
      targetLabel: account.targetLabel,
      status: account.status,
      createdAt: account.createdAt,
    }));
  }

  /** Verifies the token against Telegram, then stores it encrypted. */
  async connectTelegram(
    userId: string,
    input: { botToken: string; chatId: string },
  ): Promise<PlatformAccountView> {
    const details = await this.telegram.verify(input.botToken.trim(), input.chatId.trim());
    const sealed = sealSecret(input.botToken.trim(), this.key);
    const data = {
      encryptedSecret: sealed.ciphertext,
      iv: sealed.iv,
      authTag: sealed.authTag,
      keyVersion: sealed.keyVersion,
      label: `@${details.botUsername}`,
      targetId: details.chatId,
      targetLabel: details.chatTitle,
      status: 'ACTIVE',
    };
    const account = await this.prisma.platformAccount.upsert({
      where: { userId_platform: { userId, platform: 'TELEGRAM' } },
      create: { userId, platform: 'TELEGRAM', ...data },
      update: data,
    });
    this.logger.log(`user ${userId} connected Telegram ${data.label} -> ${data.targetId}`);
    return {
      platform: account.platform,
      label: account.label,
      targetId: account.targetId,
      targetLabel: account.targetLabel,
      status: account.status,
      createdAt: account.createdAt,
    };
  }

  async disconnect(userId: string, platform: Platform): Promise<void> {
    const { count } = await this.prisma.platformAccount.deleteMany({ where: { userId, platform } });
    if (count === 0) {
      throw new NotFoundException(`No ${platform} account is connected.`);
    }
    this.logger.log(`user ${userId} disconnected ${platform}`);
  }

  /**
   * The delivery target for one user, or null when they have no usable
   * account and the shared project account should be used instead. A record
   * that cannot be decrypted (the key changed) is treated as absent rather
   * than failing the delivery.
   */
  async resolveTelegramTarget(userId: string): Promise<PublishTarget | null> {
    const account = await this.prisma.platformAccount.findUnique({
      where: { userId_platform: { userId, platform: 'TELEGRAM' } },
    });
    if (!account?.targetId || account.status !== 'ACTIVE') return null;
    try {
      const botToken = openSecret(
        {
          ciphertext: account.encryptedSecret,
          iv: account.iv,
          authTag: account.authTag,
          keyVersion: account.keyVersion,
        },
        this.key,
      );
      return { platform: 'TELEGRAM', botToken, chatId: account.targetId };
    } catch {
      this.logger.warn(
        `Telegram credentials for user ${userId} could not be decrypted; using the shared account.`,
      );
      return null;
    }
  }

  /**
   * Starts the LinkedIn connect flow for one user: a signed state and the
   * consent URL the browser opens. Fails loudly when the deployment has no
   * LinkedIn app yet, instead of sending the user to a broken page.
   */
  beginLinkedInConnect(userId: string): { url: string } {
    const missing = this.linkedin.missingConfiguration();
    if (missing.length > 0) {
      throw new BadRequestException(
        `Connecting LinkedIn is not set up on this deployment yet: set ${missing.join(', ')} (docs/linkedin.md).`,
      );
    }
    return { url: this.linkedin.authorizeUrl(createState(userId, this.stateSecret)) };
  }

  /**
   * Finishes the flow the browser came back with. It always answers with the
   * dashboard URL to redirect to, carrying what happened: a refused or stale
   * state, a cancellation, or a failure ends on a readable page rather than a
   * JSON error in the browser.
   */
  async completeLinkedInConnect(query: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<string> {
    const back = `${this.webAppUrl}/#/connections`;
    const failed = (reason: string): string =>
      `${back}?linkedin=error&reason=${encodeURIComponent(reason)}`;

    if (query.error) {
      return failed(query.errorDescription || query.error);
    }
    const state = query.state ? readState(query.state, this.stateSecret) : null;
    if (!state) {
      return failed('That sign-in link has expired or was not started here. Connect again.');
    }
    if (!query.code) {
      return failed('LinkedIn did not send an authorization code. Connect again.');
    }
    try {
      const tokens = await this.linkedin.exchangeCode(query.code);
      const member = await this.linkedin.fetchMember(tokens.accessToken);
      await this.storeLinkedInAccount(state.userId, tokens, member);
      this.logger.log(
        `user ${state.userId} connected LinkedIn as ${member.name ?? 'an unknown member'}`,
      );
      return `${back}?linkedin=connected`;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`LinkedIn connect failed for user ${state.userId}: ${reason}`);
      return failed(reason);
    }
  }

  /**
   * The delivery target for one user's own LinkedIn account, or null when they
   * have none and the shared token should be used. A token close to expiry is
   * renewed first when LinkedIn issued a refresh token; a token that is gone
   * with no way to renew marks the row EXPIRED, so the dashboard asks the user
   * to reconnect instead of the delivery failing with an unexplained 401.
   */
  async resolveLinkedInTarget(userId: string): Promise<PublishTarget | null> {
    const account = await this.prisma.platformAccount.findUnique({
      where: { userId_platform: { userId, platform: 'LINKEDIN' } },
    });
    if (!account || account.status !== 'ACTIVE') return null;

    const payload = this.openLinkedInPayload(account);
    if (!payload) {
      this.logger.warn(
        `LinkedIn credentials for user ${userId} could not be decrypted; using the shared token.`,
      );
      return null;
    }

    const asTarget = (value: LinkedInTokenPayload): PublishTarget => ({
      platform: 'LINKEDIN',
      accessToken: value.accessToken,
      ...(value.authorUrn ? { authorUrn: value.authorUrn } : {}),
    });

    const nearExpiry =
      payload.expiresAt !== undefined &&
      payload.expiresAt - Date.now() < LINKEDIN_REFRESH_MARGIN_MS;
    if (!nearExpiry) return asTarget(payload);

    if (!payload.refreshToken) {
      await this.markLinkedInExpired(userId);
      return null;
    }
    try {
      const renewed = await this.linkedin.refresh(payload.refreshToken);
      const merged: LinkedInTokens = {
        accessToken: renewed.accessToken,
        refreshToken: renewed.refreshToken ?? payload.refreshToken,
        expiresAt: renewed.expiresAt,
      };
      const member: LinkedInMember = { authorUrn: payload.authorUrn, name: payload.name };
      await this.storeLinkedInAccount(userId, merged, member);
      return asTarget({ ...payload, accessToken: merged.accessToken });
    } catch (error) {
      // A refresh that fails while the token still works is not a dead account.
      if (payload.expiresAt !== undefined && payload.expiresAt > Date.now()) {
        return asTarget(payload);
      }
      this.logger.warn(`LinkedIn token refresh failed for user ${userId}: ${String(error)}`);
      await this.markLinkedInExpired(userId);
      return null;
    }
  }

  /** Seals one user's LinkedIn tokens as a single secret and stores them. */
  private async storeLinkedInAccount(
    userId: string,
    tokens: LinkedInTokens,
    member: LinkedInMember,
  ): Promise<void> {
    const payload: LinkedInTokenPayload = {
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
      ...(member.authorUrn ? { authorUrn: member.authorUrn } : {}),
      ...(member.name ? { name: member.name } : {}),
    };
    const sealed = sealSecret(JSON.stringify(payload), this.key);
    const data = {
      encryptedSecret: sealed.ciphertext,
      iv: sealed.iv,
      authTag: sealed.authTag,
      keyVersion: sealed.keyVersion,
      label: member.name ?? 'LinkedIn member',
      targetId: member.authorUrn ?? null,
      targetLabel: 'your LinkedIn profile',
      status: 'ACTIVE',
    };
    await this.prisma.platformAccount.upsert({
      where: { userId_platform: { userId, platform: 'LINKEDIN' } },
      create: { userId, platform: 'LINKEDIN', ...data },
      update: data,
    });
  }

  /** The sealed token payload, or null when the record cannot be read. */
  private openLinkedInPayload(account: {
    encryptedSecret: string;
    iv: string;
    authTag: string;
    keyVersion: number;
  }): LinkedInTokenPayload | null {
    let raw: string;
    try {
      raw = openSecret(
        {
          ciphertext: account.encryptedSecret,
          iv: account.iv,
          authTag: account.authTag,
          keyVersion: account.keyVersion,
        },
        this.key,
      );
    } catch {
      return null;
    }
    let parsed: Partial<LinkedInTokenPayload>;
    try {
      parsed = JSON.parse(raw) as Partial<LinkedInTokenPayload>;
    } catch {
      return null;
    }
    if (typeof parsed.accessToken !== 'string' || parsed.accessToken.length === 0) return null;
    return {
      accessToken: parsed.accessToken,
      ...(typeof parsed.refreshToken === 'string' ? { refreshToken: parsed.refreshToken } : {}),
      ...(typeof parsed.expiresAt === 'number' ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.authorUrn === 'string' ? { authorUrn: parsed.authorUrn } : {}),
      ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
    };
  }

  private async markLinkedInExpired(userId: string): Promise<void> {
    await this.prisma.platformAccount.updateMany({
      where: { userId, platform: 'LINKEDIN' },
      data: { status: 'EXPIRED' },
    });
  }

  /**
   * Starts the Facebook connect flow for one user: a signed state and the
   * consent dialog URL. Fails loudly when the deployment has no Meta app yet,
   * instead of sending the user to a broken page.
   */
  beginFacebookConnect(userId: string): { url: string } {
    const missing = this.facebook.missingConfiguration();
    if (missing.length > 0) {
      throw new BadRequestException(
        `Connecting Facebook is not set up on this deployment yet: set ${missing.join(', ')} (docs/facebook.md).`,
      );
    }
    return { url: this.facebook.authorizeUrl(createState(userId, this.stateSecret)) };
  }

  /**
   * Finishes the flow the browser came back with. The Page tokens are read
   * while the fresh token is in hand, so the connections screen can offer the
   * member's Pages straight away. A member who administers exactly one Page is
   * connected to it without a second step.
   */
  async completeFacebookConnect(query: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<string> {
    const back = `${this.webAppUrl}/#/connections`;
    const failed = (reason: string): string =>
      `${back}?facebook=error&reason=${encodeURIComponent(reason)}`;

    if (query.error) {
      return failed(query.errorDescription || query.error);
    }
    const state = query.state ? readState(query.state, this.stateSecret) : null;
    if (!state) {
      return failed('That sign-in link has expired or was not started here. Connect again.');
    }
    if (!query.code) {
      return failed('Facebook did not send an authorization code. Connect again.');
    }
    try {
      const shortLived = await this.facebook.exchangeCode(query.code);
      const tokens = await this.facebook.exchangeForLongLived(shortLived.accessToken);
      const member = await this.facebook.fetchMember(tokens.accessToken);
      const pages = await this.facebook.fetchPages(tokens.accessToken);
      const selectedPageId = pages.length === 1 ? pages[0]?.id : undefined;
      await this.storeFacebookAccount(state.userId, tokens, member, pages, selectedPageId);
      this.logger.log(
        `user ${state.userId} connected Facebook as ${member.name ?? 'an unknown member'} with ${pages.length} page(s)`,
      );
      return pages.length > 1 ? `${back}?facebook=choose` : `${back}?facebook=connected`;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Facebook connect failed for user ${state.userId}: ${reason}`);
      return failed(reason);
    }
  }

  /**
   * The Pages this user may publish as, and which one is selected. Names only:
   * the Page tokens stay inside the sealed secret.
   */
  async listFacebookPages(
    userId: string,
  ): Promise<{ pages: { id: string; name: string }[]; selectedPageId: string | null }> {
    const account = await this.prisma.platformAccount.findUnique({
      where: { userId_platform: { userId, platform: 'FACEBOOK' } },
    });
    if (!account) return { pages: [], selectedPageId: null };
    const payload = this.openFacebookPayload(account);
    if (!payload) return { pages: [], selectedPageId: null };
    return {
      pages: payload.pages.map((page) => ({ id: page.id, name: page.name })),
      selectedPageId: payload.selectedPageId ?? null,
    };
  }

  /** Picks the Page a user publishes as. The id must be one they administer. */
  async selectFacebookPage(userId: string, pageId: string): Promise<PlatformAccountView> {
    const account = await this.prisma.platformAccount.findUnique({
      where: { userId_platform: { userId, platform: 'FACEBOOK' } },
    });
    if (!account) throw new NotFoundException('No Facebook account is connected.');
    const payload = this.openFacebookPayload(account);
    if (!payload) {
      throw new BadRequestException('The stored Facebook connection could not be read; reconnect.');
    }
    const page = payload.pages.find((candidate) => candidate.id === pageId);
    if (!page) {
      throw new BadRequestException('That Page is not one this Facebook account administers.');
    }
    const sealed = sealSecret(JSON.stringify({ ...payload, selectedPageId: page.id }), this.key);
    const updated = await this.prisma.platformAccount.update({
      where: { userId_platform: { userId, platform: 'FACEBOOK' } },
      data: {
        encryptedSecret: sealed.ciphertext,
        iv: sealed.iv,
        authTag: sealed.authTag,
        keyVersion: sealed.keyVersion,
        targetId: page.id,
        targetLabel: page.name,
        status: 'ACTIVE',
      },
    });
    this.logger.log(`user ${userId} will publish Facebook as page ${page.id}`);
    return {
      platform: updated.platform,
      label: updated.label,
      targetId: updated.targetId,
      targetLabel: updated.targetLabel,
      status: updated.status,
      createdAt: updated.createdAt,
    };
  }

  /**
   * The delivery target for one user's own Facebook Page, or null when they
   * have none (or have not picked a Page yet), so the delivery uses the shared
   * account. Page tokens do not expire the way member tokens do, but a record
   * that cannot be decrypted is treated as absent rather than failing.
   */
  async resolveFacebookTarget(userId: string): Promise<PublishTarget | null> {
    const account = await this.prisma.platformAccount.findUnique({
      where: { userId_platform: { userId, platform: 'FACEBOOK' } },
    });
    if (!account || account.status !== 'ACTIVE') return null;
    const payload = this.openFacebookPayload(account);
    if (!payload) {
      this.logger.warn(
        `Facebook credentials for user ${userId} could not be decrypted; using the shared account.`,
      );
      return null;
    }
    const pageId =
      payload.selectedPageId ?? (payload.pages.length === 1 ? payload.pages[0]?.id : null);
    const page = payload.pages.find((candidate) => candidate.id === pageId);
    if (!page) return null;
    return { platform: 'FACEBOOK', pageId: page.id, pageAccessToken: page.accessToken };
  }

  /** Seals one user's Facebook tokens and Pages as a single secret. */
  private async storeFacebookAccount(
    userId: string,
    tokens: FacebookTokens,
    member: { id?: string; name?: string },
    pages: FacebookPage[],
    selectedPageId: string | undefined,
  ): Promise<void> {
    const stored: FacebookPageToken[] = pages.map((page) => ({
      id: page.id,
      name: page.name,
      accessToken: page.accessToken,
    }));
    const payload: FacebookTokenPayload = {
      accessToken: tokens.accessToken,
      ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
      ...(member.id ? { memberId: member.id } : {}),
      ...(member.name ? { memberName: member.name } : {}),
      pages: stored,
      ...(selectedPageId ? { selectedPageId } : {}),
    };
    const selected = stored.find((page) => page.id === selectedPageId);
    const sealed = sealSecret(JSON.stringify(payload), this.key);
    const data = {
      encryptedSecret: sealed.ciphertext,
      iv: sealed.iv,
      authTag: sealed.authTag,
      keyVersion: sealed.keyVersion,
      label: member.name ?? 'Facebook account',
      targetId: selected?.id ?? null,
      targetLabel: selected?.name ?? null,
      status: 'ACTIVE',
    };
    await this.prisma.platformAccount.upsert({
      where: { userId_platform: { userId, platform: 'FACEBOOK' } },
      create: { userId, platform: 'FACEBOOK', ...data },
      update: data,
    });
  }

  /** The sealed Facebook payload, or null when the record cannot be read. */
  private openFacebookPayload(account: {
    encryptedSecret: string;
    iv: string;
    authTag: string;
    keyVersion: number;
  }): FacebookTokenPayload | null {
    let raw: string;
    try {
      raw = openSecret(
        {
          ciphertext: account.encryptedSecret,
          iv: account.iv,
          authTag: account.authTag,
          keyVersion: account.keyVersion,
        },
        this.key,
      );
    } catch {
      return null;
    }
    let parsed: Partial<FacebookTokenPayload>;
    try {
      parsed = JSON.parse(raw) as Partial<FacebookTokenPayload>;
    } catch {
      return null;
    }
    if (typeof parsed.accessToken !== 'string' || parsed.accessToken.length === 0) return null;
    const pages = Array.isArray(parsed.pages)
      ? parsed.pages.filter(
          (page): page is FacebookPageToken =>
            typeof page === 'object' &&
            page !== null &&
            typeof page.id === 'string' &&
            typeof page.name === 'string' &&
            typeof page.accessToken === 'string',
        )
      : [];
    return {
      accessToken: parsed.accessToken,
      ...(typeof parsed.expiresAt === 'number' ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.memberId === 'string' ? { memberId: parsed.memberId } : {}),
      ...(typeof parsed.memberName === 'string' ? { memberName: parsed.memberName } : {}),
      pages,
      ...(typeof parsed.selectedPageId === 'string'
        ? { selectedPageId: parsed.selectedPageId }
        : {}),
    };
  }
}
