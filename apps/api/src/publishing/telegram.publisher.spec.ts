import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildPublisherRegistry } from './publisher-registry.factory.js';
import { TELEGRAM_MAX_TEXT_LENGTH, TelegramPublisher } from './telegram.publisher.js';

/**
 * Runs TelegramPublisher over real HTTP against a local stub of the Bot API
 * `sendMessage` method. No test touches the real Telegram or needs credentials.
 */
describe('TelegramPublisher', () => {
  const TOKEN = '123456:TEST-token-not-real';
  const CHAT = '-1001234567890';
  let server: Server;
  let baseUrl: string;
  let calls: { url: string; body: Record<string, unknown> }[];
  let reply: (res: import('node:http').ServerResponse) => void;

  const json = (res: import('node:http').ServerResponse, status: number, body: unknown, h = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...h });
    res.end(JSON.stringify(body));
  };

  const config = (values: Record<string, unknown>): ConfigService =>
    ({ get: (key: string) => values[key] }) as unknown as ConfigService;

  const publisher = (extra: Record<string, unknown> = {}, timeoutMs = 1000): TelegramPublisher =>
    new TelegramPublisher(
      config({
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_CHAT_ID: CHAT,
        TELEGRAM_API_BASE_URL: baseUrl,
        PUBLISH_TIMEOUT_MS: timeoutMs,
        ...extra,
      }),
    );

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        calls.push({ url: req.url ?? '', body: JSON.parse(raw || '{}') });
        reply(res);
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
    reply = (res) =>
      json(res, 200, { ok: true, result: { message_id: 77, chat: { id: Number(CHAT) } } });
  });

  it('sends plain text to the configured chat and stores chat:message as remote id', async () => {
    const outcome = await publisher().publish({ content: 'Hello *world*', idempotencyKey: 'k1' });
    expect(outcome).toEqual({ kind: 'PUBLISHED', remoteId: `${CHAT}:77`, httpStatus: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/bot${TOKEN}/sendMessage`);
    expect(calls[0].body.chat_id).toBe(CHAT);
    expect(calls[0].body.text).toBe('Hello *world*');
    expect(calls[0].body).not.toHaveProperty('parse_mode');
  });

  it('is permanent when credentials are missing, without calling out', async () => {
    const outcome = await publisher({ TELEGRAM_BOT_TOKEN: undefined }).publish({
      content: 'hi',
      idempotencyKey: 'k',
    });
    expect(outcome).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'NOT_CONFIGURED' });
    expect(calls).toHaveLength(0);
  });

  it('rejects empty and over-long text locally', async () => {
    const empty = await publisher().publish({ content: '   ', idempotencyKey: 'k' });
    expect(empty).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'EMPTY_MESSAGE' });
    const long = await publisher().publish({
      content: 'a'.repeat(TELEGRAM_MAX_TEXT_LENGTH + 1),
      idempotencyKey: 'k',
    });
    expect(long).toMatchObject({ kind: 'PERMANENT_ERROR', errorCode: 'MESSAGE_TOO_LONG' });
    const exact = await publisher().publish({
      content: 'a'.repeat(TELEGRAM_MAX_TEXT_LENGTH),
      idempotencyKey: 'k',
    });
    expect(exact.kind).toBe('PUBLISHED');
    expect(calls).toHaveLength(1);
  });

  it('classifies 429 as RATE_LIMITED using retry_after', async () => {
    reply = (res) =>
      json(res, 429, {
        ok: false,
        error_code: 429,
        description: 'Too Many Requests: retry after 12',
        parameters: { retry_after: 12 },
      });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome).toMatchObject({
      kind: 'RATE_LIMITED',
      httpStatus: 429,
      retryAfterSeconds: 12,
    });
  });

  it.each([
    [400, 'Bad Request: chat not found'],
    [401, 'Unauthorized'],
    [403, 'Forbidden: bot was kicked from the channel chat'],
    [404, 'Not Found'],
  ])('classifies %i as PERMANENT_ERROR', async (status, description) => {
    reply = (res) => json(res, status, { ok: false, error_code: status, description });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome).toMatchObject({
      kind: 'PERMANENT_ERROR',
      httpStatus: status,
      errorCode: `TELEGRAM_${status}`,
      message: description,
    });
  });

  it('treats 5xx as AMBIGUOUS because Telegram cannot deduplicate', async () => {
    reply = (res) => json(res, 502, { ok: false, error_code: 502, description: 'Bad Gateway' });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: 502 });
  });

  it('treats ok without a message id as AMBIGUOUS', async () => {
    reply = (res) => json(res, 200, { ok: true, result: {} });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome.kind).toBe('AMBIGUOUS');
  });

  it('treats a timeout as AMBIGUOUS', async () => {
    reply = () => {
      /* never answer */
    };
    const outcome = await publisher({}, 150).publish({ content: 'hi', idempotencyKey: 'k' });
    expect(outcome).toMatchObject({ kind: 'AMBIGUOUS', httpStatus: null });
  });

  it('treats a refused connection as TRANSIENT_ERROR without leaking the token', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const outcome = await publisher({
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${closedPort}`,
    }).publish({
      content: 'hi',
      idempotencyKey: 'k',
    });
    expect(outcome.kind).toBe('TRANSIENT_ERROR');
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it('removes the token if Telegram echoes it back in an error', async () => {
    reply = (res) =>
      json(res, 400, { ok: false, error_code: 400, description: `Bad Request near ${TOKEN}` });
    const outcome = await publisher().publish({ content: 'hi', idempotencyKey: 'k' });
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it('posts with the user own bot when the delivery carries a target', async () => {
    const ownToken = '999999:USER-token-not-real';
    const ownChat = '-1009999999999';
    const outcome = await publisher().publish({
      content: 'mine',
      idempotencyKey: 'k-target',
      target: { platform: 'TELEGRAM', botToken: ownToken, chatId: ownChat },
    });
    expect(outcome.kind).toBe('PUBLISHED');
    expect(calls[0].url).toBe(`/bot${ownToken}/sendMessage`);
    expect(calls[0].body.chat_id).toBe(ownChat);
  });

  it('works with only a user target and no shared configuration', async () => {
    const bare = new TelegramPublisher(
      config({ TELEGRAM_API_BASE_URL: baseUrl, PUBLISH_TIMEOUT_MS: 1000 }),
    );
    const outcome = await bare.publish({
      content: 'mine',
      idempotencyKey: 'k-only-target',
      target: {
        platform: 'TELEGRAM',
        botToken: '999999:USER-token-not-real',
        chatId: '-1009999999999',
      },
    });
    expect(outcome.kind).toBe('PUBLISHED');
    expect(calls).toHaveLength(1);
  });

  it('is registered for TELEGRAM while the other platforms stay on the mock adapter', () => {
    const registry = buildPublisherRegistry(config({}));
    expect(registry.forPlatform('TELEGRAM')).toBeInstanceOf(TelegramPublisher);
    expect(registry.forPlatform('X')).not.toBeInstanceOf(TelegramPublisher);
  });
});
