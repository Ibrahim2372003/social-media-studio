import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { MockPlatformPublisher, parseRetryAfter } from './mock-platform.publisher.js';

/**
 * Exercises MockPlatformPublisher over real HTTP against a small stub that
 * implements the documented mock-platform contract (docs/mock-platform.md):
 * bearer auth, Idempotency-Key dedup, scenario headers and Retry-After. The
 * real mock server has its own test suite in apps/mock-platform.
 */
describe('MockPlatformPublisher', () => {
  const TOKEN = 'test-token';
  let server: Server;
  let baseUrl: string;
  let stored: Map<string, { id: string; content: string }>;
  let nextId = 0;

  const publisher = (timeoutMs = 1000): MockPlatformPublisher =>
    new MockPlatformPublisher(
      {
        get: (key: string) =>
          (
            ({
              MOCK_PLATFORM_BASE_URL: baseUrl,
              MOCK_PLATFORM_TOKEN: TOKEN,
              PUBLISH_TIMEOUT_MS: timeoutMs,
            }) as Record<string, unknown>
          )[key],
      } as unknown as ConfigService,
      'X',
    );

  beforeAll(async () => {
    server = createServer((req, res) => {
      const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(body));
      };
      const error = (status: number, code: string, message: string, retryable: boolean) =>
        json(status, { error: { code, message, retryable } });

      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        error(401, 'UNAUTHORIZED', 'Missing or invalid bearer token.', false);
        return;
      }
      if (req.method !== 'POST' || req.url !== '/v1/posts') {
        error(404, 'NOT_FOUND', 'No such route.', false);
        return;
      }
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || key.length === 0) {
        error(400, 'VALIDATION_ERROR', 'The Idempotency-Key header is required.', false);
        return;
      }
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const content = (JSON.parse(body) as { content?: string }).content ?? '';
        const scenario = req.headers['x-mock-scenario'] ?? 'success';
        const respond = () => {
          switch (scenario) {
            case 'rate-limit':
              json(
                429,
                {
                  error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded.', retryable: true },
                },
                { 'retry-after': String(req.headers['x-mock-retry-after-seconds'] ?? 30) },
              );
              return;
            case 'temporary-failure':
              error(503, 'TEMPORARY_FAILURE', 'Temporarily unavailable. Safe to retry.', true);
              return;
            case 'permanent-failure':
              error(422, 'PERMANENT_FAILURE', 'Rejected permanently.', false);
              return;
            case 'ambiguous':
              // Stored, but the client sees a 500.
              stored.set(key, { id: `post-${++nextId}`, content });
              error(500, 'AMBIGUOUS_OUTCOME', 'Outcome unknown; reconcile.', true);
              return;
            case 'empty-201':
              json(201, { status: 'PUBLISHED' });
              return;
            default: {
              const existing = stored.get(key);
              if (existing && existing.content === content) {
                json(200, { id: existing.id, status: 'PUBLISHED', idempotentReplay: true });
                return;
              }
              const created = { id: `post-${++nextId}`, content };
              stored.set(key, created);
              json(201, { id: created.id, status: 'PUBLISHED', idempotentReplay: false });
            }
          }
        };
        if (scenario === 'delayed') {
          setTimeout(respond, Number(req.headers['x-mock-delay-ms'] ?? 2500));
        } else {
          respond();
        }
      });
    });
    stored = new Map();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    stored.clear();
  });

  it('publishes and returns the remote id', async () => {
    const outcome = await publisher().publish({ content: 'hello', idempotencyKey: 'k1' });
    expect(outcome).toEqual({ kind: 'PUBLISHED', remoteId: expect.any(String), httpStatus: 201 });
  });

  it('treats an idempotent replay as published, without a second remote post', async () => {
    const p = publisher();
    const first = await p.publish({ content: 'hello', idempotencyKey: 'k2' });
    const second = await p.publish({ content: 'hello', idempotencyKey: 'k2' });
    expect(first.kind).toBe('PUBLISHED');
    expect(second).toMatchObject({ kind: 'PUBLISHED', httpStatus: 200 });
    expect(stored.size).toBe(1);
  });

  it('classifies 429 as RATE_LIMITED and parses Retry-After', async () => {
    const outcome = await publisherWithScenario('rate-limit', {
      'x-mock-retry-after-seconds': '45',
    });
    expect(outcome).toMatchObject({ kind: 'RATE_LIMITED', httpStatus: 429, retryAfterSeconds: 45 });
  });

  it('classifies a retryable 503 as TRANSIENT_ERROR', async () => {
    const outcome = await publisherWithScenario('temporary-failure');
    expect(outcome).toMatchObject({ kind: 'TRANSIENT_ERROR', httpStatus: 503 });
  });

  it('classifies 422 as PERMANENT_ERROR with the platform error code', async () => {
    const outcome = await publisherWithScenario('permanent-failure');
    expect(outcome).toMatchObject({
      kind: 'PERMANENT_ERROR',
      httpStatus: 422,
      errorCode: 'PERMANENT_FAILURE',
    });
  });

  it('classifies the ambiguous scenario as AMBIGUOUS (stored but unknown)', async () => {
    const outcome = await publisherWithScenario('ambiguous');
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: 500 });
  });

  it('classifies a timeout as AMBIGUOUS because the platform may have stored the post', async () => {
    const outcome = await publisherWithScenario('delayed', { 'x-mock-delay-ms': '500' }, 50);
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: null });
  });

  it('classifies a 2xx without a post id as AMBIGUOUS', async () => {
    const outcome = await publisherWithScenario('empty-201');
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: 201 });
  });

  it('classifies a connection failure as TRANSIENT_ERROR', async () => {
    const p = new MockPlatformPublisher(
      {
        get: (key: string) =>
          (
            ({
              MOCK_PLATFORM_BASE_URL: 'http://127.0.0.1:1',
              MOCK_PLATFORM_TOKEN: TOKEN,
            }) as Record<string, unknown>
          )[key],
      } as unknown as ConfigService,
      'X',
    );
    const outcome = await p.publish({ content: 'hello', idempotencyKey: 'k3' });
    expect(outcome).toMatchObject({ kind: 'TRANSIENT_ERROR', httpStatus: null });
  });

  /** Sends the scenario headers the same way the mock platform expects them. */
  async function publisherWithScenario(
    scenario: string,
    extraHeaders: Record<string, string> = {},
    timeoutMs = 1000,
  ) {
    const p = publisher(timeoutMs);
    // The publisher owns platform headers; tests drive scenarios through the
    // stub by wrapping fetch once.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) =>
      originalFetch(input, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string>),
          'x-mock-scenario': scenario,
          ...extraHeaders,
        },
      });
    try {
      return await p.publish({ content: 'hello', idempotencyKey: `k-${scenario}-${nextId}` });
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

describe('parseRetryAfter', () => {
  it('parses delta seconds', () => {
    expect(parseRetryAfter('45')).toBe(45);
  });

  it('parses an HTTP date relative to now', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    expect(parseRetryAfter('Tue, 01 Dec 2026 12:00:30 GMT', now)).toBe(30);
  });

  it('returns null for missing or invalid values', () => {
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('soon')).toBeNull();
  });
});
