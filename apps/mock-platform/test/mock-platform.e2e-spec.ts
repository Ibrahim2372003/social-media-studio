import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { verifySignature } from '../src/signature.js';

const AUTH = { authorization: 'Bearer test-token' };
const app = createApp({ authToken: 'test-token', webhookSecret: 'test-secret' });

function publish(headers: Record<string, string>, body: unknown = { content: 'hello' }) {
  return request(app)
    .post('/v1/posts')
    .set({ ...AUTH, 'Idempotency-Key': `key-${Math.random()}`, ...headers })
    .send(body);
}

describe('mock platform e2e', () => {
  it('answers health without auth', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'mock-platform' });
  });

  it('rejects missing and wrong bearer tokens', async () => {
    expect((await request(app).post('/v1/posts').send({})).status).toBe(401);
    const wrong = await publish({ authorization: 'Bearer wrong' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error).toMatchObject({ code: 'UNAUTHORIZED', retryable: false });
  });

  it('publishes successfully and returns the post', async () => {
    const res = await publish({});
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'PUBLISHED',
      content: 'hello',
      idempotentReplay: false,
    });
    expect(res.body.id).toMatch(/^mp_/);

    const lookup = await request(app).get(`/v1/posts/${res.body.id}`).set(AUTH);
    expect(lookup.status).toBe(200);
    expect(lookup.body.id).toBe(res.body.id);
  });

  it('validates content, callbackUrl and the idempotency key', async () => {
    expect((await publish({}, { content: '' })).status).toBe(400);
    expect((await publish({}, { content: 'x'.repeat(4001) })).status).toBe(400);
    expect((await publish({}, { content: 'hi', callbackUrl: 'ftp://nope' })).status).toBe(400);
    expect((await publish({}, {})).status).toBe(400);

    const noKey = await request(app).post('/v1/posts').set(AUTH).send({ content: 'hi' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('deduplicates retries and conflicts on payload change under one key', async () => {
    const key = 'dedup-key';
    const first = await publish({ 'Idempotency-Key': key });
    const replay = await publish({ 'Idempotency-Key': key });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ id: first.body.id, idempotentReplay: true });

    const conflict = await publish({ 'Idempotency-Key': key }, { content: 'changed' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('returns 404 for unknown posts', async () => {
    const res = await request(app).get('/v1/posts/mp_missing').set(AUTH);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', retryable: false });
  });

  it('simulates rate limits with Retry-After', async () => {
    const res = await publish({
      'X-Mock-Scenario': 'rate-limit',
      'X-Mock-Retry-After-Seconds': '7',
    });
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('7');
    expect(res.body.error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
  });

  it('simulates temporary (retryable) and permanent (final) failures', async () => {
    const temporary = await publish({ 'X-Mock-Scenario': 'temporary-failure' });
    expect(temporary.status).toBe(503);
    expect(temporary.body.error).toMatchObject({ code: 'TEMPORARY_FAILURE', retryable: true });

    const permanent = await publish({ 'X-Mock-Scenario': 'permanent-failure' });
    expect(permanent.status).toBe(422);
    expect(permanent.body.error).toMatchObject({ code: 'PERMANENT_FAILURE', retryable: false });
  });

  it('simulates ambiguous outcomes: 500 to the client, but the post exists', async () => {
    const key = 'ambiguous-key';
    const res = await publish({ 'Idempotency-Key': key, 'X-Mock-Scenario': 'ambiguous' });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({ code: 'AMBIGUOUS_OUTCOME', retryable: true });

    // Reconciliation path: retrying with the same key replays the stored post.
    const replay = await publish({ 'Idempotency-Key': key });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
  });

  it('delays responses for the delayed scenario', async () => {
    const started = Date.now();
    const res = await publish({
      'X-Mock-Scenario': 'delayed',
      'X-Mock-Delay-Ms': '80',
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
    expect(res.status).toBe(201);
  });

  it('rejects unknown scenarios instead of guessing', async () => {
    const res = await publish({ 'X-Mock-Scenario': 'surprise-me' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_SCENARIO');
  });

  it('resets state through the test control endpoint', async () => {
    const created = await publish({});
    const reset = await request(app).post('/test/reset').set(AUTH);
    expect(reset.status).toBe(200);
    const lookup = await request(app).get(`/v1/posts/${created.body.id}`).set(AUTH);
    expect(lookup.status).toBe(404);
  });

  it('delivers an HMAC-signed post.published webhook', async () => {
    const received: { headers: Record<string, unknown>; rawBody: string }[] = [];
    const receiver: Server = createServer((req, res) => {
      let rawBody = '';
      req.on('data', (chunk) => (rawBody += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, rawBody });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const res = await publish(
        { 'X-Mock-Webhook-Delay-Ms': '10' },
        { content: 'webhook post', callbackUrl: `http://127.0.0.1:${port}/callback` },
      );
      expect(res.status).toBe(201);

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(received).toHaveLength(1);
      const delivery = received[0];
      expect(delivery.headers['x-mock-event']).toBe('post.published');
      const signature = delivery.headers['x-mock-signature'];
      expect(typeof signature).toBe('string');
      expect(verifySignature('test-secret', delivery.rawBody, signature as string)).toBe(true);
      expect(verifySignature('wrong-secret', delivery.rawBody, signature as string)).toBe(false);

      const event = JSON.parse(delivery.rawBody);
      expect(event.event).toBe('post.published');
      expect(event.data.post.content).toBe('webhook post');
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
    }
  });
});
