import {
  CloudinaryStorage,
  cloudinarySignature,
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
