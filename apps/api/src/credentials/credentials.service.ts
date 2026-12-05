import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { deriveCredentialKey, openSecret, sealSecret } from './secret-box.js';
import type { PublishTarget } from '../publishing/publisher.js';
import { TelegramAccountClient } from './telegram-account.client.js';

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

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramAccountClient,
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
      return { botToken, chatId: account.targetId };
    } catch {
      this.logger.warn(
        `Telegram credentials for user ${userId} could not be decrypted; using the shared account.`,
      );
      return null;
    }
  }
}
