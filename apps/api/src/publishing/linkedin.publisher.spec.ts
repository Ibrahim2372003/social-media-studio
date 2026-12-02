import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildPublisherRegistry } from './publisher-registry.factory.js';
import { LINKEDIN_MAX_POST_LENGTH, LinkedInPublisher } from './linkedin.publisher.js';

/**
 * Runs LinkedInPublisher over real HTTP against a local stub of the Share API
 * (`/v2/ugcPosts`) and the member lookup endpoints. No test touches the real
 * LinkedIn or needs credentials.
 */
describe('LinkedInPublisher', () => {
  const TOKEN = 'AQV-test-token-not-real';
  const AUTHOR = 'urn:li:person:abc123';
  let server: Server;
  let baseUrl: string;
  let calls: {
    method: string;
    url: string;
    headers: Record<string, unknown>;
    body: Record<string, unknown>;
  }[];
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

  const publisher = (extra: Record<string, unknown> = {}, timeoutMs = 1000): LinkedInPublisher =>
    new LinkedInPublisher(
      config({
        LINKEDIN_ACCESS_TOKEN: TOKEN,
        LINKEDIN_AUTHOR_URN: AUTHOR,
        LINKEDIN_API_BASE_URL: baseUrl,
        PUBLISH_TIMEOUT_MS: timeoutMs,
        ...extra,
      }),
    );

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        calls.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: raw ? JSON.parse(raw) : {},
        });
        reply(req, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    calls = [];
    reply = (_req, res) => json(res, 201, {}, { 'x-restli-id': 'urn:li:share:7001' });
  });

  const request = (content = 'Launching Social Media Studio today!') => ({
    content,
    idempotencyKey: 'k-1',
  });

  it('registers LinkedIn as a real destination and keeps X on the mock', () => {
    const registry = buildPublisherRegistry(config({}));
    expect(registry.forPlatform('LINKEDIN')).toBeInstanceOf(LinkedInPublisher);
    expect(registry.forPlatform('X')).not.toBeInstanceOf(LinkedInPublisher);
  });

  it('fails permanently with NOT_CONFIGURED when the token is missing', async () => {
    const outcome = await publisher({ LINKEDIN_ACCESS_TOKEN: undefined }).publish(request());
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'NOT_CONFIGURED' });
    expect(calls).toHaveLength(0);
  });

  it('rejects an empty post before calling LinkedIn', async () => {
    const outcome = await publisher().publish(request('   '));
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'EMPTY_POST' });
    expect(calls).toHaveLength(0);
  });

  it('rejects a post over the limit before calling LinkedIn', async () => {
    const outcome = await publisher().publish(request('x'.repeat(LINKEDIN_MAX_POST_LENGTH + 1)));
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'POST_TOO_LONG' });
    expect(calls).toHaveLength(0);
  });

  it('publishes a text share with the configured author and protocol headers', async () => {
    const outcome = await publisher().publish(request());
    expect(outcome).toEqual({
      kind: 'PUBLISHED',
      remoteId: 'urn:li:share:7001',
      httpStatus: 201,
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('/v2/ugcPosts');
    expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(call.headers['x-restli-protocol-version']).toBe('2.0.0');
    expect(call.body).toEqual({
      author: AUTHOR,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text: 'Launching Social Media Studio today!' },
          shareMediaCategory: 'NONE',
        },
      },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    });
  });

  it('honors LINKEDIN_VISIBILITY=CONNECTIONS', async () => {
    const outcome = await publisher({ LINKEDIN_VISIBILITY: 'CONNECTIONS' }).publish(request());
    expect(outcome.kind).toBe('PUBLISHED');
    expect(calls[0].body).toMatchObject({
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'CONNECTIONS' },
    });
  });

  it('resolves the author through /v2/userinfo when no URN is configured', async () => {
    reply = (req, res) => {
      if (req.url === '/v2/userinfo') return json(res, 200, { sub: 'member-9' });
      return json(res, 201, {}, { 'x-restli-id': 'urn:li:share:7002' });
    };
    const outcome = await publisher({ LINKEDIN_AUTHOR_URN: undefined }).publish(request());
    expect(outcome).toEqual({
      kind: 'PUBLISHED',
      remoteId: 'urn:li:share:7002',
      httpStatus: 201,
    });
    expect(calls.map((c) => c.url)).toEqual(['/v2/userinfo', '/v2/ugcPosts']);
    expect(calls[1].body).toMatchObject({ author: 'urn:li:person:member-9' });
  });

  it('falls back to /v2/me when userinfo is not allowed', async () => {
    reply = (req, res) => {
      if (req.url === '/v2/userinfo') return json(res, 403, { message: 'Not enough permissions' });
      if (req.url === '/v2/me') return json(res, 200, { id: 'member-8' });
      return json(res, 201, {}, { 'x-restli-id': 'urn:li:share:7003' });
    };
    const outcome = await publisher({ LINKEDIN_AUTHOR_URN: undefined }).publish(request());
    expect(outcome.kind).toBe('PUBLISHED');
    expect(calls[2].body).toMatchObject({ author: 'urn:li:person:member-8' });
  });

  it('fails permanently when the member cannot be resolved', async () => {
    reply = (_req, res) => json(res, 403, { message: 'Not enough permissions' });
    const outcome = await publisher({ LINKEDIN_AUTHOR_URN: undefined }).publish(request());
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'AUTHOR_UNKNOWN' });
    expect(calls.map((c) => c.url)).toEqual(['/v2/userinfo', '/v2/me']);
  });

  it('maps 201 without an X-RestLi-Id header to AMBIGUOUS', async () => {
    reply = (_req, res) => json(res, 201, {});
    const outcome = await publisher().publish(request());
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: 201 });
  });

  it('maps 429 to RATE_LIMITED and honors the Retry-After header', async () => {
    reply = (_req, res) => json(res, 429, { message: 'Throttle limit' }, { 'retry-after': '120' });
    const outcome = await publisher().publish(request());
    expect(outcome).toEqual({
      kind: 'RATE_LIMITED',
      message: 'Throttle limit',
      httpStatus: 429,
      retryAfterSeconds: 120,
    });
  });

  it('maps 401 and 403 to a permanent error that names the fix', async () => {
    for (const status of [401, 403]) {
      reply = (_req, res) => json(res, status, { message: 'Expired token' });
      const outcome = await publisher().publish(request());
      expect(outcome).toMatchObject({
        kind: 'PERMANENT_ERROR',
        httpStatus: status,
        errorCode: `LINKEDIN_${status}`,
      });
      if (outcome.kind === 'PERMANENT_ERROR') {
        expect(outcome.message).toContain('Renew the LinkedIn access token');
      }
    }
  });

  it('maps other 4xx to PERMANENT_ERROR', async () => {
    reply = (_req, res) => json(res, 422, { message: 'Invalid share content' });
    const outcome = await publisher().publish(request());
    expect(outcome).toMatchObject({
      kind: 'PERMANENT_ERROR',
      httpStatus: 422,
      errorCode: 'LINKEDIN_422',
    });
  });

  it('maps 5xx to AMBIGUOUS because the share may exist', async () => {
    reply = (_req, res) => json(res, 500, { message: 'Internal error' });
    const outcome = await publisher().publish(request());
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: 500 });
  });

  it('maps a timeout to AMBIGUOUS', async () => {
    reply = () => {
      /* never answer */
    };
    const outcome = await publisher({}, 100).publish(request());
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: null });
  });

  it('maps a refused connection to TRANSIENT_ERROR', async () => {
    const closed = await new Promise<Server>((resolve) => {
      const s = createServer();
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const outcome = await publisher({
      LINKEDIN_API_BASE_URL: `http://127.0.0.1:${port}`,
    }).publish(request());
    expect(outcome).toMatchObject({ kind: 'TRANSIENT_ERROR', httpStatus: null });
  });

  it('never leaks the token into error messages', async () => {
    reply = (_req, res) => json(res, 400, { message: `Rejected for token ${TOKEN}` });
    const outcome = await publisher().publish(request());
    expect(outcome.kind).toBe('PERMANENT_ERROR');
    if (outcome.kind === 'PERMANENT_ERROR') {
      expect(outcome.message).not.toContain(TOKEN);
      expect(outcome.message).toContain('[redacted]');
    }
  });
});
