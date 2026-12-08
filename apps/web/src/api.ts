/**
 * Where the API lives. Development keeps `/api`, which the Vite dev server
 * proxies to the API; a deployed build sets `VITE_API_BASE_URL` to the API's
 * public origin (see apps/web/.env.example).
 */
export function apiBase(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  return configured && configured.length > 0 ? configured.replace(/\/+$/, '') : '/api';
}

/** Joins the API base with a path that starts with a slash. */
export function apiUrl(path: string): string {
  return `${apiBase()}${path}`;
}

export interface HealthResponse {
  status: 'ok';
  uptimeSeconds: number;
  timestamp: string;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(apiUrl('/health'));
  if (!res.ok) {
    throw new Error(`Health check failed with status ${res.status}`);
  }
  return (await res.json()) as HealthResponse;
}

export type Platform = 'X' | 'LINKEDIN' | 'FACEBOOK' | 'INSTAGRAM' | 'TELEGRAM';
export type PostStatus =
  'DRAFT' | 'READY' | 'PENDING_APPROVAL' | 'APPROVED' | 'SCHEDULED' | 'ARCHIVED';
export type CampaignStatus = 'ACTIVE' | 'ARCHIVED';
export type DeliveryState =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'PUBLISHED'
  | 'RETRY_WAITING'
  | 'FAILED'
  | 'RECONCILIATION_REQUIRED'
  | 'CANCELLED';

export interface PlatformAccountView {
  platform: Platform;
  /** The account, for display: "@studio_bot". */
  label: string | null;
  /** Where posts go: a chat id or handle. */
  targetId: string | null;
  /** Human name of the destination, e.g. the channel title. */
  targetLabel: string | null;
  status: string;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface Campaign {
  id: string;
  name: string;
  description: string | null;
  goal: string | null;
  status: CampaignStatus;
  createdAt: string;
}

export interface PostVersion {
  id: string;
  postId: string;
  number: number;
  content: string;
  source: 'USER' | 'AI_ACCEPTED' | 'RESTORED';
  createdAt: string;
}

export interface PostMedia {
  id: string;
  url: string;
  filename: string;
  contentType: string;
  /** IMAGE or VIDEO. */
  kind: 'IMAGE' | 'VIDEO';
  /** Length of a video in seconds; null for images. */
  durationSeconds: number | null;
  bytes: number;
  /** True when the upload never left the process (local/test runs). */
  mock: boolean;
  createdAt: string;
}

/** What the API hands the browser so it can upload the file to the media store itself. */
export interface MediaSignature {
  cloudName: string;
  apiKey: string;
  timestamp: string;
  folder: string;
  signature: string;
  uploadUrl: string;
  maxBytes: number;
  allowedTypes: string[];
}

/** The store's answer to a direct upload, before the API records it. */
export interface StoredUpload {
  publicId: string;
  url: string;
  bytes: number;
}

export interface Post {
  id: string;
  campaignId: string | null;
  status: PostStatus;
  /** Latest note from the approval round, if the post went through one. */
  approvalNote?: string | null;
  approvalRequestedAt?: string | null;
  approvedAt?: string | null;
  targetPlatforms: Platform[];
  scheduledAt: string | null;
  createdAt: string;
  updatedAt: string;
  currentVersion: PostVersion | null;
  media?: PostMedia[];
}

export interface Delivery {
  id: string;
  postId: string;
  postVersionId: string;
  platform: Platform;
  state: DeliveryState;
  remoteId: string | null;
  attemptCount: number;
  nextRetryAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AiOperation =
  'CORRECT' | 'IMPROVE' | 'REVIEW' | 'EXPLAIN' | 'ALTERNATIVES' | 'ADAPT' | 'HASHTAGS';

export interface ReviewResult {
  verdict: 'ready' | 'needs_changes';
  score: number;
  issues: { code: string; severity: 'error' | 'warning' | 'info'; message: string }[];
}
export interface TextResult {
  text: string;
  notes: string[];
}
export interface ExplainResult {
  summary: string;
  tone: string;
  language: string;
  wordCount: number;
  sentenceCount: number;
  hashtags: string[];
  mentions: string[];
  urls: string[];
}
export interface AlternativesResult {
  alternatives: { label: string; text: string }[];
}
export interface HashtagsResult {
  hashtags: string[];
  notes: string[];
}

export interface AiSuggestion {
  operation: AiOperation;
  postId: string;
  baseVersionId: string;
  editable: boolean;
  provider: string;
  promptVersion: string;
  language: string;
  platform: string | null;
  original: string;
  result: TextResult | ReviewResult | ExplainResult | AlternativesResult | HashtagsResult;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TOKEN_KEY = 'studio.tokens';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Tokens live in localStorage, which is simple but readable by any script on
 * the page. Acceptable for this app; see docs/dashboard.md.
 */
export function loadTokens(): Tokens | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    return null;
  }
}

function saveTokens(tokens: Tokens | null): void {
  if (tokens) localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
  else localStorage.removeItem(TOKEN_KEY);
}

type Listener = () => void;
const logoutListeners = new Set<Listener>();
export function onSessionEnded(fn: Listener): () => void {
  logoutListeners.add(fn);
  return () => logoutListeners.delete(fn);
}

const guestWriteListeners = new Set<Listener>();
/**
 * Fires when the API refuses a write because this is a read-only guest
 * session. The server is the one enforcing it; this only lets the dashboard
 * answer with "create an account" instead of a bare error.
 */
export function onGuestWriteAttempt(fn: Listener): () => void {
  guestWriteListeners.add(fn);
  return () => guestWriteListeners.delete(fn);
}

export function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'message' in body) {
    const m = (body as { message: unknown }).message;
    if (Array.isArray(m)) return m.join(', ');
    if (typeof m === 'string') return m;
  }
  return fallback;
}

let refreshing: Promise<boolean> | null = null;

async function refreshTokens(): Promise<boolean> {
  const current = loadTokens();
  if (!current) return false;
  refreshing ??= (async () => {
    try {
      const res = await fetch(apiUrl('/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      if (!res.ok) return false;
      const next = (await res.json()) as Tokens;
      saveTokens({ accessToken: next.accessToken, refreshToken: next.refreshToken });
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean } = {},
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const tokens = loadTokens();
  if (init.auth !== false && tokens) headers.Authorization = `Bearer ${tokens.accessToken}`;
  const res = await fetch(apiUrl(path), {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 401 && init.auth !== false && !retried) {
    if (await refreshTokens()) return request<T>(path, init, true);
    saveTokens(null);
    logoutListeners.forEach((fn) => fn());
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    if (
      res.status === 403 &&
      body !== null &&
      typeof body === 'object' &&
      (body as { error?: string }).error === 'guest_read_only'
    ) {
      guestWriteListeners.forEach((fn) => fn());
    }
    throw new ApiError(errorMessage(body, `Request failed with status ${res.status}`), res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  async login(email: string, password: string): Promise<void> {
    const t = await request<Tokens>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    });
    saveTokens({ accessToken: t.accessToken, refreshToken: t.refreshToken });
  },
  async register(email: string, password: string, name?: string): Promise<void> {
    const t = await request<Tokens>('/auth/register', {
      method: 'POST',
      body: { email, password, ...(name ? { name } : {}) },
      auth: false,
    });
    saveTokens({ accessToken: t.accessToken, refreshToken: t.refreshToken });
  },
  async logout(): Promise<void> {
    const t = loadTokens();
    saveTokens(null);
    if (t) {
      await request<void>('/auth/logout', {
        method: 'POST',
        body: { refreshToken: t.refreshToken },
        auth: false,
      }).catch(() => undefined);
    }
  },
  me: () =>
    request<{
      id: string;
      email: string | null;
      name: string | null;
      /** USER for a real account, DEMO for a demo visitor, GUEST for read-only browsing. */
      role: 'USER' | 'DEMO' | 'GUEST';
    }>('/auth/me'),

  /** "Try demo": a throwaway account seeded with sample content. */
  async startDemo(): Promise<void> {
    const t = await request<Tokens>('/auth/demo', { method: 'POST', auth: false });
    saveTokens({ accessToken: t.accessToken, refreshToken: t.refreshToken });
  },
  /** Guest mode: read-only tokens over the shared sample workspace. */
  async startGuest(): Promise<void> {
    const t = await request<Tokens>('/auth/guest', { method: 'POST', auth: false });
    saveTokens({ accessToken: t.accessToken, refreshToken: t.refreshToken });
  },
  /** Leaving the demo deletes the throwaway account, then drops the session. */
  async exitDemo(): Promise<void> {
    await request<{ deleted: boolean }>('/auth/demo', { method: 'DELETE' }).catch(() => undefined);
    saveTokens(null);
  },

  listCampaigns: (
    p: { status?: CampaignStatus; q?: string; page?: number; pageSize?: number } = {},
  ) => request<Page<Campaign>>(`/campaigns${qs({ pageSize: 100, ...p })}`),
  createCampaign: (body: { name: string; description?: string; goal?: string }) =>
    request<Campaign>('/campaigns', { method: 'POST', body }),
  updateCampaign: (
    id: string,
    body: Partial<Pick<Campaign, 'name' | 'description' | 'goal' | 'status'>>,
  ) => request<Campaign>(`/campaigns/${id}`, { method: 'PATCH', body }),
  deleteCampaign: (id: string) => request<void>(`/campaigns/${id}`, { method: 'DELETE' }),

  listPosts: (
    p: {
      status?: PostStatus;
      campaignId?: string;
      q?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => request<Page<Post>>(`/posts${qs({ pageSize: 100, ...p })}`),
  getPost: (id: string) => request<Post>(`/posts/${id}`),
  createPost: (body: { content: string; campaignId?: string; targetPlatforms?: Platform[] }) =>
    request<Post>('/posts', { method: 'POST', body }),
  updatePost: (
    id: string,
    body: {
      content?: string;
      baseVersionId?: string;
      source?: 'USER' | 'AI_ACCEPTED';
      campaignId?: string | null;
      targetPlatforms?: Platform[];
    },
  ) => request<Post>(`/posts/${id}`, { method: 'PATCH', body }),
  /** Asks for a signature so the browser can upload the file straight to the store. */
  mediaSignature: (postId: string, kind: 'image' | 'video' = 'image') =>
    request<MediaSignature>(`/posts/${postId}/media/signature`, {
      method: 'POST',
      body: { kind },
    }),
  /** Records a direct upload the browser made; the bytes never reach the API. */
  registerMedia: (
    postId: string,
    body: {
      publicId: string;
      url: string;
      contentType: string;
      filename: string;
      bytes: number;
      durationSeconds?: number;
    },
  ) => request<PostMedia>(`/posts/${postId}/media/register`, { method: 'POST', body }),
  /** Base64 upload through the API, kept for tests and clients that cannot upload directly. */
  uploadMedia: (postId: string, body: { filename: string; contentType: string; data: string }) =>
    request<PostMedia>(`/posts/${postId}/media`, { method: 'POST', body }),
  deleteMedia: (postId: string, mediaId: string) =>
    request<{ id: string; deleted: boolean }>(`/posts/${postId}/media/${mediaId}`, {
      method: 'DELETE',
    }),
  weeklySummary: () => request<{ text: string }>('/reports/weekly'),
  sendWeeklySummary: () =>
    request<{ text: string; sent: boolean; message?: string }>('/reports/weekly', {
      method: 'POST',
    }),
  changeStatus: (id: string, body: { status: PostStatus; scheduledAt?: string; note?: string }) =>
    request<Post>(`/posts/${id}/status`, { method: 'POST', body }),
  deletePost: (id: string) => request<void>(`/posts/${id}`, { method: 'DELETE' }),
  listVersions: (id: string) => request<PostVersion[]>(`/posts/${id}/versions`),
  restoreVersion: (id: string, versionId: string) =>
    request<Post>(`/posts/${id}/versions/${versionId}/restore`, { method: 'POST' }),

  runAi: (id: string, body: { operation: AiOperation; platform?: Platform; count?: number }) =>
    request<AiSuggestion>(`/posts/${id}/ai`, { method: 'POST', body }),

  publish: (id: string, idempotencyKey: string) =>
    request<{ postId: string; postVersionId: string; deliveries: Delivery[] }>(
      `/posts/${id}/publish`,
      { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey } },
    ),
  listDeliveries: (id: string) => request<Delivery[]>(`/posts/${id}/deliveries`),
  retryDelivery: (id: string) => request<Delivery>(`/deliveries/${id}/retry`, { method: 'POST' }),
  reconcileDelivery: (id: string) =>
    request<Delivery>(`/deliveries/${id}/reconcile`, { method: 'POST' }),

  listPlatformAccounts: () => request<PlatformAccountView[]>('/platform-accounts'),
  connectTelegramAccount: (body: { botToken: string; chatId: string }) =>
    request<PlatformAccountView>('/platform-accounts/telegram', { method: 'POST', body }),
  /** The LinkedIn consent URL to open; the API signs the flow's state. */
  linkedinAuthorizeUrl: () => request<{ url: string }>('/platform-accounts/linkedin/authorize'),
  /** The Facebook consent URL to open; the API signs the flow's state. */
  facebookAuthorizeUrl: () => request<{ url: string }>('/platform-accounts/facebook/authorize'),
  /** The Pages this Facebook account may publish as, and the selected one. */
  facebookPages: () =>
    request<{ pages: { id: string; name: string }[]; selectedPageId: string | null }>(
      '/platform-accounts/facebook/pages',
    ),
  selectFacebookPage: (pageId: string) =>
    request<PlatformAccountView>('/platform-accounts/facebook/page', {
      method: 'POST',
      body: { pageId },
    }),
  disconnectPlatformAccount: (platform: Platform) =>
    request<void>(`/platform-accounts/${platform.toLowerCase()}`, { method: 'DELETE' }),
};
