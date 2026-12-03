import { createHash } from 'node:crypto';

/** What a successful upload gives back. */
export interface StoredMedia {
  url: string;
  /** Provider-side id, used to delete the asset again. */
  publicId: string | null;
  /** True when nothing was really uploaded (dev and test runs). */
  mock: boolean;
}

export interface MediaUpload {
  data: Buffer;
  contentType: string;
  filename: string;
}

/**
 * Storage is a tiny interface on purpose: Cloudinary is the only real
 * implementation today, and the mock keeps tests and CI free of credentials.
 */
export interface MediaStorage {
  readonly configured: boolean;
  upload(ownerId: string, file: MediaUpload): Promise<StoredMedia>;
}

export const MEDIA_STORAGE = 'MEDIA_STORAGE';
/** Uploads are capped well below Cloudinary's free-plan limits. */
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

/**
 * Cloudinary signs an upload with the SHA-1 of the alphabetically sorted
 * parameters plus the API secret. Kept pure so it can be tested without a
 * network call.
 */
export function cloudinarySignature(params: Record<string, string>, apiSecret: string): string {
  const toSign = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return createHash('sha1').update(`${toSign}${apiSecret}`).digest('hex');
}

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folder: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

/** Uploads to Cloudinary's free tier with a signed request (no unsigned preset). */
export class CloudinaryStorage implements MediaStorage {
  readonly configured = true;

  constructor(private readonly config: CloudinaryConfig) {}

  async upload(ownerId: string, file: MediaUpload): Promise<StoredMedia> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const folder = `${this.config.folder}/${ownerId}`;
    const signature = cloudinarySignature({ folder, timestamp }, this.config.apiSecret);
    const form = new FormData();
    form.set('file', `data:${file.contentType};base64,${file.data.toString('base64')}`);
    form.set('api_key', this.config.apiKey);
    form.set('timestamp', timestamp);
    form.set('folder', folder);
    form.set('signature', signature);

    const base = (this.config.apiBaseUrl ?? 'https://api.cloudinary.com').replace(/\/$/, '');
    const response = await fetch(`${base}/v1_1/${this.config.cloudName}/image/upload`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 15000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      secure_url?: string;
      public_id?: string;
      error?: { message?: string };
    };
    if (!response.ok || !body.secure_url) {
      throw new Error(
        `Cloudinary rejected the upload (${response.status}): ${body.error?.message ?? 'no reason given'}`,
      );
    }
    return { url: body.secure_url, publicId: body.public_id ?? null, mock: false };
  }
}

/**
 * Used when no Cloudinary credentials exist and the app is running tests.
 * Nothing leaves the process; the URL is deterministic so assertions are easy.
 */
export class MockMediaStorage implements MediaStorage {
  readonly configured = true;

  async upload(ownerId: string, file: MediaUpload): Promise<StoredMedia> {
    const hash = createHash('sha256').update(file.data).digest('hex').slice(0, 16);
    return {
      url: `https://mock.invalid/media/${ownerId}/${hash}.${file.contentType.split('/')[1] ?? 'bin'}`,
      publicId: `mock/${hash}`,
      mock: true,
    };
  }
}

/**
 * Picks the storage. Test runs always get the mock so CI needs no credentials;
 * everywhere else a missing configuration is a clear error, never a silent
 * fallback that pretends an image was stored.
 */
export function mediaStorageFromEnv(env: Record<string, string | undefined>): MediaStorage {
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  const apiKey = env.CLOUDINARY_API_KEY;
  const apiSecret = env.CLOUDINARY_API_SECRET;
  if (cloudName && apiKey && apiSecret) {
    return new CloudinaryStorage({
      cloudName,
      apiKey,
      apiSecret,
      folder: env.CLOUDINARY_FOLDER ?? 'social-media-studio',
      apiBaseUrl: env.CLOUDINARY_API_BASE_URL,
    });
  }
  if (env.NODE_ENV === 'test') return new MockMediaStorage();
  throw new Error(
    'Media storage is not configured: set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET (free tier).',
  );
}
