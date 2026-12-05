import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

/**
 * Envelope for secrets the app has to keep and read back, such as a user's
 * Telegram bot token. AES-256-GCM with a fresh IV per record, so a database
 * leak alone does not reveal anything. The key is derived once from the
 * deployment secret (CREDENTIAL_ENCRYPTION_KEY, or JWT_ACCESS_SECRET when the
 * dedicated key is not set) and never leaves the process.
 */
export const SECRET_KEY_VERSION = 1;

const IV_BYTES = 12;
const KEY_BYTES = 32;
/**
 * Changing this string makes every stored secret unreadable, because the
 * derived key changes. Never change it.
 */
const KEY_SALT = 'studio-platform-credentials-v1';

export interface SealedSecret {
  /** Base64 ciphertext. */
  ciphertext: string;
  /** Base64 initialisation vector, unique per record. */
  iv: string;
  /** Base64 GCM authentication tag. */
  authTag: string;
  /** Which derivation produced the key, so a rotation can be handled later. */
  keyVersion: number;
}

export function deriveCredentialKey(material: string): Buffer {
  return scryptSync(material, KEY_SALT, KEY_BYTES);
}

export function sealSecret(plaintext: string, key: Buffer): SealedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion: SECRET_KEY_VERSION,
  };
}

/** Throws when the record was tampered with or the key changed. */
export function openSecret(sealed: SealedSecret, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}
