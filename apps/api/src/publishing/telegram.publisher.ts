import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Platform } from '@prisma/client';
import { PublishOutcome, PublishRequest, SocialPublisher } from './publisher.js';

export const TELEGRAM_DEFAULT_API_URL = 'https://api.telegram.org';
/** sendMessage accepts 1 to 4096 characters of text. */
export const TELEGRAM_MAX_TEXT_LENGTH = 4096;

interface TelegramResponse {
  ok?: boolean;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
  result?: { message_id?: number; chat?: { id?: number | string } };
}

/** Error codes that prove the request never reached Telegram. */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * SocialPublisher for the Telegram Bot API (`sendMessage`).
 *
 * Telegram has no idempotency key and bots cannot look a message up again, so
 * the engine's usual "resend with the same key" cannot deduplicate here. The
 * classification therefore never guesses:
 * - ok with a message id -> PUBLISHED, remote id `<chat id>:<message id>`.
 * - 429 -> RATE_LIMITED, honoring `parameters.retry_after`.
 * - 400, 401, 403, 404 and other 4xx -> PERMANENT_ERROR (bad token, bot not in
 *   the chat, chat not found, text rejected). Retrying cannot help.
 * - 5xx, timeouts and unclear network failures -> AMBIGUOUS, because the
 *   message may already be in the chat. The delivery stops in
 *   RECONCILIATION_REQUIRED and a person checks the chat first.
 * - Failures that prove nothing was sent (connection refused, DNS) -> TRANSIENT_ERROR.
 *
 * The bot token is a secret: it is only read from configuration and is
 * removed from every message this adapter returns.
 */
@Injectable()
export class TelegramPublisher implements SocialPublisher {
  readonly platform: Platform = 'TELEGRAM';
  private readonly token: string | undefined;
  private readonly chatId: string | undefined;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.token = config.get<string>('TELEGRAM_BOT_TOKEN') || undefined;
    this.chatId = config.get<string>('TELEGRAM_CHAT_ID') || undefined;
    this.baseUrl = (
      config.get<string>('TELEGRAM_API_BASE_URL') ?? TELEGRAM_DEFAULT_API_URL
    ).replace(/\/$/, '');
    this.timeoutMs = config.get<number>('PUBLISH_TIMEOUT_MS') ?? 5000;
  }

  get configured(): boolean {
    return Boolean(this.token && this.chatId);
  }

  async publish(request: PublishRequest): Promise<PublishOutcome> {
    // A user's own bot wins over the shared project bot (docs/credentials.md).
    const own = request.target?.platform === 'TELEGRAM' ? request.target : undefined;
    const token = own?.botToken ?? this.token;
    const chatId = own?.chatId ?? this.chatId;
    if (!token || !chatId) {
      return {
        kind: 'PERMANENT_ERROR',
        message: 'Telegram is not configured: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.',
        httpStatus: 0,
        errorCode: 'NOT_CONFIGURED',
      };
    }
    const text = request.content;
    if (text.trim().length === 0) {
      return {
        kind: 'PERMANENT_ERROR',
        message: 'Telegram does not accept an empty message.',
        httpStatus: 0,
        errorCode: 'EMPTY_MESSAGE',
      };
    }
    if (text.length > TELEGRAM_MAX_TEXT_LENGTH) {
      return {
        kind: 'PERMANENT_ERROR',
        message: `Telegram messages are limited to ${TELEGRAM_MAX_TEXT_LENGTH} characters; this one has ${text.length}.`,
        httpStatus: 0,
        errorCode: 'MESSAGE_TOO_LONG',
      };
    }

    const redact = (value: string): string => value.split(token).join('[redacted]');

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Plain text on purpose: no parse_mode, so user content is never
        // interpreted as markup and needs no escaping.
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: false }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        return {
          kind: 'AMBIGUOUS',
          message: `Timed out after ${this.timeoutMs} ms waiting for Telegram; the message may have been sent.`,
          httpStatus: null,
        };
      }
      const cause = (error as { cause?: { code?: string } } | null)?.cause;
      const detail = redact(error instanceof Error ? error.message : String(error));
      if (cause?.code && NOT_SENT_CODES.has(cause.code)) {
        return {
          kind: 'TRANSIENT_ERROR',
          message: `Could not reach Telegram (${cause.code}); nothing was sent.`,
          httpStatus: null,
        };
      }
      return {
        kind: 'AMBIGUOUS',
        message: `Network error talking to Telegram: ${detail}. The message may have been sent.`,
        httpStatus: null,
      };
    }

    const body = (await response.json().catch(() => null)) as TelegramResponse | null;
    const description = redact(body?.description ?? response.statusText ?? 'Unknown error');
    const status = response.status;

    if (status === 200 && body?.ok === true) {
      const messageId = body.result?.message_id;
      if (typeof messageId === 'number') {
        const chat = body.result?.chat?.id ?? chatId;
        return { kind: 'PUBLISHED', remoteId: `${chat}:${messageId}`, httpStatus: status };
      }
      return {
        kind: 'AMBIGUOUS',
        message: 'Telegram answered ok without a message id; outcome unknown.',
        httpStatus: status,
      };
    }
    if (status === 429) {
      const retryAfter = body?.parameters?.retry_after;
      return {
        kind: 'RATE_LIMITED',
        message: description,
        httpStatus: 429,
        retryAfterSeconds:
          typeof retryAfter === 'number' && retryAfter >= 0
            ? Math.floor(retryAfter)
            : (parseHeaderSeconds(response.headers.get('retry-after')) ?? null),
      };
    }
    if (status >= 500) {
      return { kind: 'AMBIGUOUS', message: description, httpStatus: status };
    }
    return {
      kind: 'PERMANENT_ERROR',
      message: description,
      httpStatus: status,
      errorCode: `TELEGRAM_${body?.error_code ?? status}`,
    };
  }
}

function parseHeaderSeconds(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
}
