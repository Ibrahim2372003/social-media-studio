import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TELEGRAM_DEFAULT_API_URL } from '../publishing/telegram.publisher.js';

export interface TelegramAccountDetails {
  /** Bot username without the @, as Telegram reports it. */
  botUsername: string;
  /** Chat id Telegram resolved from the handle the user typed. */
  chatId: string;
  /** Channel title, for the connections screen. */
  chatTitle: string;
}

interface BotApiResponse<T> {
  ok?: boolean;
  error_code?: number;
  description?: string;
  result?: T;
}

/**
 * Checks a bot token and channel against the Bot API before anything is
 * stored: the token must work, the chat must be visible to the bot, and the
 * bot must be an admin there. Every failure becomes one readable message, and
 * the token never appears in an error.
 */
@Injectable()
export class TelegramAccountClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.baseUrl = (
      config.get<string>('TELEGRAM_API_BASE_URL') ?? TELEGRAM_DEFAULT_API_URL
    ).replace(/\/$/, '');
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  async verify(botToken: string, chatId: string): Promise<TelegramAccountDetails> {
    const me = await this.call<{ id: number; username?: string }>(botToken, 'getMe', {});
    const chat = await this.call<{ id: number | string; title?: string; username?: string }>(
      botToken,
      'getChat',
      { chat_id: chatId },
    );
    const member = await this.call<{ status?: string }>(botToken, 'getChatMember', {
      chat_id: chatId,
      user_id: me.id,
    });
    const status = member.status ?? '';
    if (status !== 'administrator' && status !== 'creator') {
      throw new BadRequestException(
        'That bot is not an admin of the channel. Add it as an administrator (with permission to post), then connect again.',
      );
    }
    return {
      botUsername: me.username ?? 'bot',
      chatId: String(chat.id),
      chatTitle: chat.title ?? (chat.username ? `@${chat.username}` : String(chat.id)),
    };
  }

  private async call<T>(
    botToken: string,
    method: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/bot${botToken}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BadRequestException('Could not reach Telegram to check that account. Try again.');
    }
    const payload = (await response.json().catch(() => null)) as BotApiResponse<T> | null;
    if (response.ok && payload?.ok === true && payload.result !== undefined) {
      return payload.result;
    }
    throw new BadRequestException(this.explain(method, response.status, payload?.error_code));
  }

  private explain(method: string, status: number, errorCode?: number): string {
    if (status === 401 || errorCode === 401) {
      return 'Telegram rejected that bot token. Copy it again from @BotFather.';
    }
    if (errorCode === 400 || errorCode === 404) {
      if (method === 'getChat' || method === 'getChatMember') {
        return 'Telegram could not find that channel for this bot. Check the @handle, and make sure the bot was added to the channel as an admin.';
      }
      return 'Telegram rejected the bot token format. Copy it again from @BotFather.';
    }
    return 'Telegram could not check that account right now. Try again in a moment.';
  }
}
