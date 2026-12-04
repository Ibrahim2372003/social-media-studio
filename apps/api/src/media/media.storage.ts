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

/** The two kinds of file a post can carry. */
export type MediaKind = 'image' | 'video';

/**
 * What the browser needs to upload straight to the store, so the file never
 * travels through the API. The signature is minted per user and per post view,
 * covers the folder, and expires with Cloudinary's timestamp window.
 */
export interface SignedUpload {
  cloudName: string;
  apiKey: string;
  timestamp: string;
  folder: string;
  signature: string;
  /** The exact URL the browser posts the file to. */
  uploadUrl: string;
  /** Cap the browser should check before it starts, in bytes. */
  maxBytes: number;
  allowedTypes: readonly string[];
}

/** What the browser reports after it uploaded a file itself. */
export interface MediaClaim {
  publicId: string;
  url: string;
  contentType: string;
  filename: string;
  /** Size the browser measured; the store's own answer wins when it has one. */
  bytes: number;
  /** Length of a video in seconds, as the browser read it from the file. */
  durationSeconds?: number;
}

export interface ClaimedMedia extends StoredMedia {
  bytes: number;
}

/**
 * `invalid` means the browser handed back something that is not an upload of
 * ours, which is the client's fault (400). `upstream` means we could not
 * confirm it with the store, which is not (502).
 */
export class MediaClaimError extends Error {
  constructor(
    message: string,
    readonly reason: 'invalid' | 'upstream',
  ) {
    super(message);
    this.name = 'MediaClaimError';
  }
}

/**
 * Storage is a tiny interface on purpose: Cloudinary is the only real
 * implementation today, and the mock keeps tests and CI free of credentials.
 */
export interface MediaStorage {
  readonly configured: boolean;
  /** Server-side upload, kept for tests and clients that cannot upload directly. */
  upload(ownerId: string, file: MediaUpload): Promise<StoredMedia>;
  /** Mints what the browser needs to upload the file itself. */
  sign(ownerId: string, kind?: MediaKind): Promise<SignedUpload>;
  /** Confirms an upload the browser made and returns the facts worth storing. */
  claim(ownerId: string, input: MediaClaim): Promise<ClaimedMedia>;
}

export const MEDIA_STORAGE = 'MEDIA_STORAGE';
/** Cloudinary's free plan takes 10 MB per image and 100 MB per video. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const ALLOWED_VIDEO_TYPES = ['video/mp4'] as const;
/** LinkedIn caps a post video at 15 minutes and so does Instagram, so that is ours too. */
export const MIN_VIDEO_SECONDS = 3;
export const MAX_VIDEO_SECONDS = 15 * 60;

/** Which kind a content type belongs to, or null when we do not take it. */
export function mediaKindFor(contentType: string): MediaKind | null {
  if ((ALLOWED_IMAGE_TYPES as readonly string[]).includes(contentType)) return 'image';
  if ((ALLOWED_VIDEO_TYPES as readonly string[]).includes(contentType)) return 'video';
  return null;
}

export function maxBytesFor(kind: MediaKind): number {
  return kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
}

export function allowedTypesFor(kind: MediaKind): readonly string[] {
  return kind === 'video' ? ALLOWED_VIDEO_TYPES : ALLOWED_IMAGE_TYPES;
}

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

/** The URL prefix every asset of ours lives under. */
export function cloudinaryAssetPrefix(cloudName: string, kind: MediaKind = 'image'): string {
  return `https://res.cloudinary.com/${cloudName}/${kind}/upload/`;
}

/**
 * True when a URL the browser reported is really an upload of ours: our cloud,
 * the right resource kind, and this owner's folder inside the path. Anything
 * else is refused before it can become a row that points at a stranger's file.
 */
export function isOwnedCloudinaryUrl(
  url: string,
  cloudName: string,
  folder: string,
  kind: MediaKind = 'image',
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') return false;
  if (!parsed.pathname.startsWith(`/${cloudName}/${kind}/upload/`)) return false;
  return parsed.pathname.includes(`/${folder}/`);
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

  private base(): string {
    return (this.config.apiBaseUrl ?? 'https://api.cloudinary.com').replace(/\/$/, '');
  }

  private folderFor(ownerId: string): string {
    return `${this.config.folder}/${ownerId}`;
  }

  async upload(ownerId: string, file: MediaUpload): Promise<StoredMedia> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const folder = this.folderFor(ownerId);
    const signature = cloudinarySignature({ folder, timestamp }, this.config.apiSecret);
    const form = new FormData();
    form.set('file', `data:${file.contentType};base64,${file.data.toString('base64')}`);
    form.set('api_key', this.config.apiKey);
    form.set('timestamp', timestamp);
    form.set('folder', folder);
    form.set('signature', signature);

    const response = await fetch(`${this.base()}/v1_1/${this.config.cloudName}/image/upload`, {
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

  /**
   * The signature covers the folder and a timestamp. The browser posts the file
   * with those two values plus the signature, so it can only ever write inside
   * its own folder, and only for about an hour.
   */
  async sign(ownerId: string, kind: MediaKind = 'image'): Promise<SignedUpload> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const folder = this.folderFor(ownerId);
    const signature = cloudinarySignature({ folder, timestamp }, this.config.apiSecret);
    return {
      cloudName: this.config.cloudName,
      apiKey: this.config.apiKey,
      timestamp,
      folder,
      signature,
      uploadUrl: `${this.base()}/v1_1/${this.config.cloudName}/${kind}/upload`,
      maxBytes: maxBytesFor(kind),
      allowedTypes: allowedTypesFor(kind),
    };
  }

  async claim(ownerId: string, input: MediaClaim): Promise<ClaimedMedia> {
    const folder = this.folderFor(ownerId);
    const kind: MediaKind = input.contentType.startsWith('video/') ? 'video' : 'image';
    if (!isOwnedCloudinaryUrl(input.url, this.config.cloudName, folder, kind)) {
      throw new MediaClaimError("That upload is not one of this account's images.", 'invalid');
    }
    if (!input.publicId.startsWith(`${folder}/`)) {
      throw new MediaClaimError('That upload belongs to another account.', 'invalid');
    }
    return {
      url: input.url,
      publicId: input.publicId,
      mock: false,
      bytes: await this.measure(input.url, input.bytes),
    };
  }

  /** Asks the CDN how big the asset really is; falls back to the browser's number. */
  private async measure(url: string, claimed: number): Promise<number> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15000),
      });
    } catch (error) {
      throw new MediaClaimError(
        `The image store could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        'upstream',
      );
    }
    if (!response.ok) {
      throw new MediaClaimError(
        `The image store has no asset at that URL (${response.status}).`,
        'upstream',
      );
    }
    const length = Number(response.headers.get('content-length') ?? '');
    return Number.isFinite(length) && length > 0 ? length : claimed;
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

  async sign(ownerId: string, kind: MediaKind = 'image'): Promise<SignedUpload> {
    return {
      cloudName: 'mock-cloud',
      apiKey: 'mock-key',
      timestamp: String(Math.floor(Date.now() / 1000)),
      folder: `mock/${ownerId}`,
      signature: 'mock-signature',
      uploadUrl: `https://mock.invalid/${kind}/upload`,
      maxBytes: maxBytesFor(kind),
      allowedTypes: allowedTypesFor(kind),
    };
  }

  async claim(ownerId: string, input: MediaClaim): Promise<ClaimedMedia> {
    if (!input.url.startsWith(`https://mock.invalid/media/${ownerId}/`)) {
      throw new MediaClaimError("That upload is not one of this account's images.", 'invalid');
    }
    return { url: input.url, publicId: input.publicId, mock: true, bytes: input.bytes };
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
