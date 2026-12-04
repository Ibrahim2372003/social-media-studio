import {
  CloudinaryStorage,
  cloudinarySignature,
  isOwnedCloudinaryUrl,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  MediaClaimError,
  mediaStorageFromEnv,
  MockMediaStorage,
} from './media.storage.js';

describe('cloudinarySignature', () => {
  it('sorts the parameters and appends the secret', () => {
    // Alphabetical order is folder, timestamp; SHA-1 of that plus the secret.
    const signature = cloudinarySignature(
      { timestamp: '1700000000', folder: 'studio/user-1' },
      'secret',
    );
    expect(signature).toMatch(/^[0-9a-f]{40}$/);
    // Same inputs in a different order sign identically.
    expect(
      cloudinarySignature({ folder: 'studio/user-1', timestamp: '1700000000' }, 'secret'),
    ).toBe(signature);
    // A different secret gives a different signature.
    expect(
      cloudinarySignature({ folder: 'studio/user-1', timestamp: '1700000000' }, 'other'),
    ).not.toBe(signature);
  });
});

describe('mediaStorageFromEnv', () => {
  it('uses Cloudinary when all three credentials exist', () => {
    const storage = mediaStorageFromEnv({
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_KEY: 'key',
      CLOUDINARY_API_SECRET: 'secret',
    });
    expect(storage).toBeInstanceOf(CloudinaryStorage);
    expect(storage.configured).toBe(true);
  });

  it('falls back to the mock in test runs so CI needs no credentials', () => {
    expect(mediaStorageFromEnv({ NODE_ENV: 'test' })).toBeInstanceOf(MockMediaStorage);
  });

  it('refuses to pretend outside tests when nothing is configured', () => {
    expect(() => mediaStorageFromEnv({ NODE_ENV: 'production' })).toThrow(/CLOUDINARY_CLOUD_NAME/);
  });

  it('does not accept a half-configured setup', () => {
    expect(() =>
      mediaStorageFromEnv({ CLOUDINARY_CLOUD_NAME: 'demo', NODE_ENV: 'production' }),
    ).toThrow(/not configured/);
  });
});

describe('MockMediaStorage', () => {
  it('returns a deterministic URL and never leaves the process', async () => {
    const storage = new MockMediaStorage();
    const file = {
      data: Buffer.from('not-a-real-png'),
      contentType: 'image/png',
      filename: 'a.png',
    };
    const first = await storage.upload('user-1', file);
    const second = await storage.upload('user-1', file);
    expect(first.url).toBe(second.url);
    expect(first.url).toMatch(/^https:\/\/mock\.invalid\/media\/user-1\/[0-9a-f]{16}\.png$/);
    expect(first.mock).toBe(true);
  });
});

describe('isOwnedCloudinaryUrl', () => {
  const cloud = 'demo-cloud';
  const folder = 'social-media-studio/user-1';
  const good = `https://res.cloudinary.com/demo-cloud/image/upload/v1712/${folder}/photo.jpg`;

  it('accepts an upload inside the owner folder', () => {
    expect(isOwnedCloudinaryUrl(good, cloud, folder)).toBe(true);
  });

  it('rejects another cloud, another kind, another folder and non-URLs', () => {
    expect(isOwnedCloudinaryUrl(good.replace('demo-cloud', 'other'), cloud, folder)).toBe(false);
    expect(
      isOwnedCloudinaryUrl(good.replace('/image/upload/', '/video/upload/'), cloud, folder),
    ).toBe(false);
    expect(
      isOwnedCloudinaryUrl(good.replace(folder, 'social-media-studio/user-2'), cloud, folder),
    ).toBe(false);
    expect(isOwnedCloudinaryUrl('https://example.com/photo.jpg', cloud, folder)).toBe(false);
    expect(isOwnedCloudinaryUrl('not a url', cloud, folder)).toBe(false);
  });
});

describe('CloudinaryStorage direct uploads', () => {
  const storage = new CloudinaryStorage({
    cloudName: 'demo-cloud',
    apiKey: 'key',
    apiSecret: 'secret',
    folder: 'social-media-studio',
  });

  it('signs an upload that can only write inside the owner folder', async () => {
    const signed = await storage.sign('user-1');
    expect(signed.folder).toBe('social-media-studio/user-1');
    expect(signed.uploadUrl).toBe('https://api.cloudinary.com/v1_1/demo-cloud/image/upload');
    expect(signed.maxBytes).toBe(MAX_IMAGE_BYTES);
    expect(signed.signature).toBe(
      cloudinarySignature({ folder: signed.folder, timestamp: signed.timestamp }, 'secret'),
    );
  });

  it('signs a video upload with the video endpoint and the 100 MB cap', async () => {
    const signed = await storage.sign('user-1', 'video');
    expect(signed.uploadUrl).toBe('https://api.cloudinary.com/v1_1/demo-cloud/video/upload');
    expect(signed.maxBytes).toBe(MAX_VIDEO_BYTES);
    expect(signed.allowedTypes).toEqual(['video/mp4']);
  });

  it('refuses a claim that is not one of our uploads, without calling the store', async () => {
    await expect(
      storage.claim('user-1', {
        publicId: 'x/y',
        url: 'https://example.com/a.png',
        contentType: 'image/png',
        filename: 'a.png',
        bytes: 10,
      }),
    ).rejects.toBeInstanceOf(MediaClaimError);
  });

  it('refuses a claim whose public id sits in another folder', async () => {
    const url =
      'https://res.cloudinary.com/demo-cloud/image/upload/v1/social-media-studio/user-1/a.png';
    await expect(
      storage.claim('user-1', {
        publicId: 'social-media-studio/user-2/a',
        url,
        contentType: 'image/png',
        filename: 'a.png',
        bytes: 10,
      }),
    ).rejects.toThrow(/another account/);
  });
});

describe('MockMediaStorage direct uploads', () => {
  const storage = new MockMediaStorage();

  it('signs and claims its own uploads', async () => {
    const signed = await storage.sign('user-1');
    expect(signed.maxBytes).toBe(MAX_IMAGE_BYTES);
    const claimed = await storage.claim('user-1', {
      publicId: 'mock/a',
      url: 'https://mock.invalid/media/user-1/a.png',
      contentType: 'image/png',
      filename: 'a.png',
      bytes: 42,
    });
    expect(claimed.bytes).toBe(42);
    expect(claimed.mock).toBe(true);
  });

  it('refuses an upload that belongs to another owner', async () => {
    await expect(
      storage.claim('user-1', {
        publicId: 'mock/a',
        url: 'https://mock.invalid/media/user-2/a.png',
        contentType: 'image/png',
        filename: 'a.png',
        bytes: 42,
      }),
    ).rejects.toBeInstanceOf(MediaClaimError);
  });
});
