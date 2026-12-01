import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { parseScenarioHeaders, type ScenarioOptions } from './scenarios.js';
import { MockPlatformStore, type StoredPost } from './store.js';
import { schedulePostPublishedWebhook, type WebhookLogger } from './webhooks.js';

const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
const MAX_CONTENT_LENGTH = 4000;

interface ErrorBody {
  error: { code: string; message: string; retryable: boolean };
}

function errorBody(code: string, message: string, retryable: boolean): ErrorBody {
  return { error: { code, message, retryable } };
}

function postView(post: StoredPost, idempotentReplay: boolean): Record<string, unknown> {
  return {
    id: post.id,
    status: post.status,
    content: post.content,
    callbackUrl: post.callbackUrl,
    idempotencyKey: post.idempotencyKey,
    createdAt: post.createdAt,
    idempotentReplay,
  };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CreateAppOptions {
  authToken: string;
  webhookSecret: string;
  store?: MockPlatformStore;
  logger?: WebhookLogger;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();
  const store = options.store ?? new MockPlatformStore();
  app.use(express.json());

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'mock-platform' });
  });

  // Everything below requires the mock bearer token.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const authorization = firstHeader(req.headers.authorization);
    if (authorization !== `Bearer ${options.authToken}`) {
      res.status(401).json(errorBody('UNAUTHORIZED', 'Missing or invalid bearer token.', false));
      return;
    }
    next();
  });

  app.post('/v1/posts', async (req: Request, res: Response) => {
    const idempotencyKey = firstHeader(req.headers[IDEMPOTENCY_KEY_HEADER]);
    if (!idempotencyKey || idempotencyKey.length > 255) {
      res
        .status(400)
        .json(
          errorBody(
            'VALIDATION_ERROR',
            'The Idempotency-Key header is required (1-255 characters).',
            false,
          ),
        );
      return;
    }

    const scenario = parseScenarioHeaders(req.headers as Record<string, string | undefined>);
    if ('error' in scenario) {
      res.status(400).json(errorBody('UNKNOWN_SCENARIO', scenario.error, false));
      return;
    }

    const body = req.body as { content?: unknown; callbackUrl?: unknown };
    const content = typeof body?.content === 'string' ? body.content : '';
    if (content.trim().length === 0 || content.length > MAX_CONTENT_LENGTH) {
      res
        .status(400)
        .json(
          errorBody(
            'VALIDATION_ERROR',
            `content must be a non-empty string of at most ${MAX_CONTENT_LENGTH} characters.`,
            false,
          ),
        );
      return;
    }
    let callbackUrl: string | null = null;
    if (body?.callbackUrl !== undefined && body.callbackUrl !== null) {
      if (typeof body.callbackUrl !== 'string') {
        res
          .status(400)
          .json(errorBody('VALIDATION_ERROR', 'callbackUrl must be a string URL.', false));
        return;
      }
      try {
        const parsed = new URL(body.callbackUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('unsupported protocol');
        }
        callbackUrl = body.callbackUrl;
      } catch {
        res
          .status(400)
          .json(errorBody('VALIDATION_ERROR', 'callbackUrl must be an http or https URL.', false));
        return;
      }
    }

    const publish = (): { status: number; body: Record<string, unknown> | ErrorBody } => {
      const result = store.publish({ content, callbackUrl, idempotencyKey });
      if (result.kind === 'conflict') {
        return {
          status: 409,
          body: errorBody(
            'IDEMPOTENCY_CONFLICT',
            'This Idempotency-Key was already used with a different payload.',
            false,
          ),
        };
      }
      if (result.kind === 'created') {
        schedulePostPublishedWebhook({
          post: result.post,
          secret: options.webhookSecret,
          delayMs: (scenario as ScenarioOptions).webhookDelayMs,
          logger: options.logger,
        });
        return { status: 201, body: postView(result.post, false) };
      }
      return { status: 200, body: postView(result.post, true) };
    };

    switch (scenario.scenario) {
      case 'rate-limit':
        res
          .status(429)
          .set('Retry-After', String(scenario.retryAfterSeconds))
          .json(
            errorBody(
              'RATE_LIMITED',
              `Rate limit exceeded. Retry after ${scenario.retryAfterSeconds} seconds.`,
              true,
            ),
          );
        return;
      case 'temporary-failure':
        res
          .status(503)
          .json(
            errorBody(
              'TEMPORARY_FAILURE',
              'The platform is temporarily unavailable. Safe to retry.',
              true,
            ),
          );
        return;
      case 'permanent-failure':
        res
          .status(422)
          .json(
            errorBody(
              'PERMANENT_FAILURE',
              'The platform rejected the post permanently. Do not retry unchanged.',
              false,
            ),
          );
        return;
      case 'ambiguous': {
        // The post IS created (and its webhook fires), but the client sees a
        // 500: the classic "did it publish?" outcome. Status lookup resolves it.
        const created = store.publish({ content, callbackUrl, idempotencyKey });
        if (created.kind === 'created') {
          schedulePostPublishedWebhook({
            post: created.post,
            secret: options.webhookSecret,
            delayMs: scenario.webhookDelayMs,
            logger: options.logger,
          });
        }
        res
          .status(500)
          .json(
            errorBody(
              'AMBIGUOUS_OUTCOME',
              'The platform failed after receiving the post. The outcome is unknown; reconcile with GET /v1/posts/:id.',
              true,
            ),
          );
        return;
      }
      case 'delayed': {
        await sleep(scenario.delayMs);
        const outcome = publish();
        res.status(outcome.status).json(outcome.body);
        return;
      }
      case 'success': {
        const outcome = publish();
        res.status(outcome.status).json(outcome.body);
        return;
      }
    }
  });

  app.get('/v1/posts/:id', (req: Request, res: Response) => {
    const post = store.getPost(String(req.params.id));
    if (!post) {
      res.status(404).json(errorBody('NOT_FOUND', 'No post with this id.', false));
      return;
    }
    res.json(postView(post, false));
  });

  // Test control: clear all posts and idempotency keys.
  app.post('/test/reset', (_req: Request, res: Response) => {
    store.reset();
    res.json({ status: 'reset' });
  });

  // Malformed JSON bodies land here instead of Express' default HTML error.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError) {
      res.status(400).json(errorBody('VALIDATION_ERROR', 'Request body is not valid JSON.', false));
      return;
    }
    next(err);
  });

  return app;
}
