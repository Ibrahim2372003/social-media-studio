import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  apiBase,
  ApiError,
  errorMessage,
  fetchHealth,
  loadTokens,
  onSessionEnded,
} from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchHealth', () => {
  it('returns the parsed body on success', async () => {
    const body = { status: 'ok', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00.000Z' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => body }));
    await expect(fetchHealth()).resolves.toEqual(body);
  });

  it('throws on a non-OK response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    await expect(fetchHealth()).rejects.toThrow(/503/);
  });
});

describe('api client', () => {
  function memoryStorage() {
    const store = new Map<string, string>();
    return {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  }
  const json = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  it('turns validation messages into one readable string', () => {
    expect(errorMessage({ message: ['a', 'b'] }, 'x')).toBe('a, b');
    expect(errorMessage({ message: 'nope' }, 'x')).toBe('nope');
    expect(errorMessage(null, 'fallback')).toBe('fallback');
  });

  it('stores tokens on login and sends them as a bearer header', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { accessToken: 'a1', refreshToken: 'r1' }))
      .mockResolvedValueOnce(json(200, { items: [], page: 1, pageSize: 100, total: 0 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.login('a@b.co', 'secret123');
    await api.listCampaigns();
    const init = fetchMock.mock.calls[1]![1] as { headers: Record<string, string> };
    expect(init.headers.Authorization).toBe('Bearer a1');
  });

  it('refreshes once on 401 and retries the request', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    localStorage.setItem(
      'studio.tokens',
      JSON.stringify({ accessToken: 'old', refreshToken: 'r1' }),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { message: 'expired' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'new', refreshToken: 'r2' }))
      .mockResolvedValueOnce(json(200, { id: '1', email: 'a@b.co', name: null }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.me()).resolves.toMatchObject({ email: 'a@b.co' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(loadTokens()).toEqual({ accessToken: 'new', refreshToken: 'r2' });
  });

  it('ends the session when the refresh fails', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    localStorage.setItem(
      'studio.tokens',
      JSON.stringify({ accessToken: 'old', refreshToken: 'r1' }),
    );
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(401, { message: 'Unauthorized' })));
    const ended = vi.fn();
    const off = onSessionEnded(ended);
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    off();
    expect(ended).toHaveBeenCalled();
    expect(loadTokens()).toBeNull();
  });

  it('sends the Idempotency-Key header when publishing', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json(200, { postId: 'p', postVersionId: 'v', deliveries: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await api.publish('p', 'key-1');
    const init = fetchMock.mock.calls[0]![1] as { headers: Record<string, string> };
    expect(init.headers['Idempotency-Key']).toBe('key-1');
  });
});

describe('API base', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('falls back to /api so the dev proxy keeps working', () => {
    expect(apiBase()).toBe('/api');
  });

  it('uses VITE_API_BASE_URL in a deployed build', () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://social-media-studio-api.onrender.com/');
    expect(apiBase()).toBe('https://social-media-studio-api.onrender.com');
  });

  it('sends requests to the configured origin', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.com');
    const body = { status: 'ok', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00.000Z' };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchHealth()).resolves.toEqual(body);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.com/health');
  });
});
