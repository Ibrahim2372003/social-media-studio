import { MockPlatformStore } from './store.js';

describe('MockPlatformStore', () => {
  it('creates a published post with an id and timestamp', () => {
    const store = new MockPlatformStore();
    const result = store.publish({
      content: 'hello',
      callbackUrl: null,
      idempotencyKey: 'key-1',
    });
    expect(result.kind).toBe('created');
    if (result.kind !== 'created') return;
    expect(result.post.id).toMatch(/^mp_/);
    expect(result.post.status).toBe('PUBLISHED');
    expect(store.getPost(result.post.id)?.content).toBe('hello');
  });

  it('replays the same key and payload without creating a second post', () => {
    const store = new MockPlatformStore();
    const first = store.publish({ content: 'hi', callbackUrl: null, idempotencyKey: 'k' });
    const second = store.publish({ content: 'hi', callbackUrl: null, idempotencyKey: 'k' });
    expect(second.kind).toBe('replay');
    if (first.kind === 'created' && second.kind === 'replay') {
      expect(second.post.id).toBe(first.post.id);
    }
  });

  it('conflicts when the key is reused with a different payload', () => {
    const store = new MockPlatformStore();
    store.publish({ content: 'one', callbackUrl: null, idempotencyKey: 'k' });
    expect(store.publish({ content: 'two', callbackUrl: null, idempotencyKey: 'k' }).kind).toBe(
      'conflict',
    );
    expect(
      store.publish({
        content: 'one',
        callbackUrl: 'http://localhost:9/hook',
        idempotencyKey: 'k',
      }).kind,
    ).toBe('conflict');
  });

  it('reset clears posts and idempotency keys', () => {
    const store = new MockPlatformStore();
    const result = store.publish({ content: 'hi', callbackUrl: null, idempotencyKey: 'k' });
    store.reset();
    if (result.kind === 'created') {
      expect(store.getPost(result.post.id)).toBeUndefined();
    }
    expect(store.publish({ content: 'hi', callbackUrl: null, idempotencyKey: 'k' }).kind).toBe(
      'created',
    );
  });
});
