import { deriveCredentialKey, openSecret, sealSecret } from './secret-box.js';

describe('secret box', () => {
  const key = deriveCredentialKey('test-key-material');
  const token = '123456:TEST-bot-token-not-real';

  it('reads back exactly what it sealed', () => {
    const sealed = sealSecret(token, key);
    expect(sealed.ciphertext).not.toContain(token);
    expect(openSecret(sealed, key)).toBe(token);
  });

  it('uses a fresh IV, so the same secret seals differently every time', () => {
    const a = sealSecret(token, key);
    const b = sealSecret(token, key);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('refuses a record sealed with another key', () => {
    const sealed = sealSecret(token, deriveCredentialKey('other-material'));
    expect(() => openSecret(sealed, key)).toThrow();
  });

  it('refuses a tampered ciphertext', () => {
    const sealed = sealSecret(token, key);
    const bytes = Buffer.from(sealed.ciphertext, 'base64');
    bytes[0] = bytes[0]! ^ 0xff;
    expect(() => openSecret({ ...sealed, ciphertext: bytes.toString('base64') }, key)).toThrow();
  });
});
