import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The `state` parameter of the LinkedIn OAuth redirect. The callback comes
 * back in the browser without a bearer token, so the state is what proves
 * which user started the flow, that it was this deployment that signed it,
 * and that it is still fresh. Nothing is stored server-side: a flow the user
 * abandons leaves no row behind.
 */
export interface LinkedInOAuthState {
  /** The user who started the flow. */
  userId: string;
  /** Epoch milliseconds after which the state is refused. */
  expiresAt: number;
  /** Makes two states for the same user differ, so one cannot be replayed. */
  nonce: string;
}

/** How long a user has to finish the LinkedIn consent screen. */
export const LINKEDIN_STATE_TTL_MS = 10 * 60 * 1000;

/** Signs a fresh state for one user. */
export function createState(userId: string, secret: string, now: number = Date.now()): string {
  const payload: LinkedInOAuthState = {
    userId,
    expiresAt: now + LINKEDIN_STATE_TTL_MS,
    nonce: randomBytes(12).toString('base64url'),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/**
 * Returns the state a token carries, or null when it is malformed, signed
 * with another secret, or past its expiry. Callers treat null as "refuse the
 * callback"; there is no partial result.
 */
export function readState(
  token: string,
  secret: string,
  now: number = Date.now(),
): LinkedInOAuthState | null {
  const [body, signature, ...rest] = token.split('.');
  if (!body || !signature || rest.length > 0) return null;

  const given = Buffer.from(signature, 'utf8');
  const wanted = Buffer.from(sign(body, secret), 'utf8');
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Partial<LinkedInOAuthState>;
  if (typeof candidate.userId !== 'string' || candidate.userId.length === 0) return null;
  if (typeof candidate.expiresAt !== 'number' || candidate.expiresAt <= now) return null;
  if (typeof candidate.nonce !== 'string' || candidate.nonce.length === 0) return null;
  return { userId: candidate.userId, expiresAt: candidate.expiresAt, nonce: candidate.nonce };
}

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}
