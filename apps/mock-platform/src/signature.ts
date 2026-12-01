import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signatures follow the common `t=<unix seconds>,v1=<hex HMAC>`
 * scheme: v1 is HMAC-SHA256 over `<t>.<raw body>` with the shared secret.
 * Receivers must recompute over the raw request body and compare in
 * constant time, and reject timestamps outside their tolerance.
 */
export function signPayload(secret: string, timestampSeconds: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex');
}

export function buildSignatureHeader(
  secret: string,
  rawBody: string,
  nowMs: number = Date.now(),
): string {
  const timestampSeconds = Math.floor(nowMs / 1000);
  return `t=${timestampSeconds},v1=${signPayload(secret, timestampSeconds, rawBody)}`;
}

export function verifySignature(
  secret: string,
  rawBody: string,
  header: string,
  toleranceSeconds = 300,
  nowMs: number = Date.now(),
): boolean {
  const parts = new Map(
    header
      .split(',')
      .map((part) => part.split('=') as [string, string])
      .filter((pair) => pair.length === 2),
  );
  const timestamp = Number.parseInt(parts.get('t') ?? '', 10);
  const signature = parts.get('v1');
  if (Number.isNaN(timestamp) || !signature) {
    return false;
  }
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp) > toleranceSeconds) {
    return false;
  }
  const expected = Buffer.from(signPayload(secret, timestamp, rawBody), 'utf8');
  const received = Buffer.from(signature, 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}
