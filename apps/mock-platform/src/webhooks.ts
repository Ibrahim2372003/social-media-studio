import { buildSignatureHeader } from './signature.js';
import type { StoredPost } from './store.js';

export interface PostPublishedEvent {
  event: 'post.published';
  data: { post: StoredPost };
  sentAt: string;
}

export interface WebhookLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

const silentLogger: WebhookLogger = { warn: () => undefined };

/**
 * Delivers a `post.published` callback once, after the requested delay.
 * Delivery failures are logged, not retried: retry policy belongs to the
 * publishing engine, and Phase 4 documents single-attempt delivery.
 */
export function schedulePostPublishedWebhook(input: {
  post: StoredPost;
  secret: string;
  delayMs: number;
  logger?: WebhookLogger;
}): void {
  const { post, secret, delayMs } = input;
  if (!post.callbackUrl) {
    return;
  }
  const logger = input.logger ?? silentLogger;
  const timer = setTimeout(() => {
    void deliver(post, secret, logger);
  }, delayMs);
  // Never keep a process alive only for a pending webhook.
  timer.unref();
}

async function deliver(post: StoredPost, secret: string, logger: WebhookLogger): Promise<void> {
  const event: PostPublishedEvent = {
    event: 'post.published',
    data: { post },
    sentAt: new Date().toISOString(),
  };
  const rawBody = JSON.stringify(event);
  try {
    const response = await fetch(post.callbackUrl as string, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mock-event': event.event,
        'x-mock-signature': buildSignatureHeader(secret, rawBody),
      },
      body: rawBody,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      logger.warn('webhook delivery returned a non-2xx status', {
        postId: post.id,
        status: response.status,
      });
    }
  } catch (error) {
    logger.warn('webhook delivery failed', {
      postId: post.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
