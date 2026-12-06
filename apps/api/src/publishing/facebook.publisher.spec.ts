import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildPublisherRegistry } from './publisher-registry.factory.js';
import { FACEBOOK_MAX_POST_LENGTH, FacebookPublisher } from './facebook.publisher.js';

/**
 * Runs FacebookPublisher over real HTTP against a local stub of the Graph
 * feed endpoint (`/{version}/{page-id}/feed`). No test touches the real
 * Facebook or needs credentials.
 */
describe('FacebookPublisher', () => {
  const PAGE_ID = '147068215000000';
  const PAGE_TOKEN = 'EAAB-test-page-token-not-real';
  let server: Server;
  let baseUrl: string;
  let calls: { method: string; url: string; body: string }[];
  let reply: (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ) => void;

  const json = (
    res: import('node:http').ServerResponse,
    status: number,
    body: unknown,
    headers = {},
  ) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const config = (values: Record<string, unknown>): ConfigService =>
    ({ get: (key: string) => values[key] }) as unknown as ConfigService;

  const publisher = (extra: Record<string, unknown> = {}, timeoutMs = 1000): FacebookPublisher =>
    new FacebookPublisher(
      config({
        FACEBOOK_GRAPH_BASE_URL: baseUrl,
        FACEBOOK_GRAPH_VERSION: 'v27.0',
        PUBLISH_TIMEOUT_MS: timeoutMs,
        ...extra,
      }),
    );

  const target = { platform: 'FACEBOOK' as const, pageId: PAGE_ID, pageAccessToken: PAGE_TOKEN };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        calls.push({ method: req.method ?? '', url: req.url ?? '', body: raw });
        reply(req, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    calls = [];
    reply = (_req, res) => json(res, 200, { id: `${PAGE_ID}_101` });
  });

  it('posts to the Page feed with the Page token and reports the post id', async () => {
    const outcome = await publisher().publish({
      content: 'مرحبا من الاستوديو',
      idempotencyKey: 'delivery-1',
      target,
    });
    expect(outcome).toEqual({
      kind: 'PUBLISHED',
      remoteId: `${PAGE_ID}_101`,
      httpStatus: 200,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/v27.0/${PAGE_ID}/feed`);
    const body = new URLSearchParams(calls[0]?.body);
    expect(body.get('message')).toBe('مرحبا من الاستوديو');
    expect(body.get('access_token')).toBe(PAGE_TOKEN);
  });

  it('refuses to publish without a connected Page', async () => {
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome.kind).toBe('PERMANENT_ERROR');
    expect(calls).toHaveLength(0);
  });

  it('rejects an empty post before calling Facebook', async () => {
    const outcome = await publisher().publish({ content: '   ', idempotencyKey: 'k', target });
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'EMPTY_POST' });
    expect(calls).toHaveLength(0);
  });

  it('rejects a post over the Facebook limit', async () => {
    const outcome = await publisher().publish({
      content: 'x'.repeat(FACEBOOK_MAX_POST_LENGTH + 1),
      idempotencyKey: 'k',
      target,
    });
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'POST_TOO_LONG' });
  });

  it('treats an expired token as permanent and never leaks it', async () => {
    reply = (_req, res) =>
      json(res, 400, {
        error: { message: `Error validating access token: ${PAGE_TOKEN}`, code: 190 },
      });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k', target });
    expect(outcome.kind).toBe('PERMANENT_ERROR');
    const message = 'message' in outcome ? outcome.message : '';
    expect(message).not.toContain(PAGE_TOKEN);
    expect(message).toContain('[redacted]');
  });

  it('honours Retry-After on a rate limit', async () => {
    reply = (_req, res) =>
      json(
        res,
        429,
        { error: { message: 'Application request limit reached', code: 4 } },
        { 'retry-after': '120' },
      );
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k', target });
    expect(outcome).toEqual({
      kind: 'RATE_LIMITED',
      message: 'Application request limit reached',
      httpStatus: 429,
      retryAfterSeconds: 120,
    });
  });

  it('treats a 5xx as ambiguous, because the post may exist', async () => {
    reply = (_req, res) => json(res, 503, { error: { message: 'Service unavailable' } });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k', target });
    expect(outcome.kind).toBe('AMBIGUOUS');
  });

  it('is the registry publisher for FACEBOOK', () => {
    const registry = buildPublisherRegistry(config({ FACEBOOK_GRAPH_BASE_URL: baseUrl }));
    expect(registry.forPlatform('FACEBOOK')).toBeInstanceOf(FacebookPublisher);
  });
});
