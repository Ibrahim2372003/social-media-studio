import { DeliveryState, PublishAttemptOutcome } from '@prisma/client';
import { PublishOutcome } from './publisher.js';

/** First retry wait; doubles per attempt up to MAX_RETRY_SECONDS. */
export const BASE_RETRY_SECONDS = 30;
export const MAX_RETRY_SECONDS = 900;
/** Retry-After hints are honored but capped at one hour. */
export const MAX_RETRY_AFTER_SECONDS = 3600;

export function outcomeOf(kind: PublishOutcome['kind']): PublishAttemptOutcome {
  switch (kind) {
    case 'PUBLISHED':
      return 'SUCCESS';
    case 'RATE_LIMITED':
      return 'RATE_LIMITED';
    case 'TRANSIENT_ERROR':
      return 'TRANSIENT_ERROR';
    case 'PERMANENT_ERROR':
      return 'PERMANENT_ERROR';
    case 'AMBIGUOUS':
      return 'AMBIGUOUS';
  }
}

/**
 * Bounded exponential backoff with a small jitter. `retryAfterSeconds` (from
 * a 429) wins over the computed backoff. `random` is injectable so tests are
 * deterministic.
 */
export function retryDelaySeconds(
  attemptNumber: number,
  retryAfterSeconds: number | null,
  random: () => number = Math.random,
): number {
  if (retryAfterSeconds != null) {
    return Math.min(Math.max(Math.floor(retryAfterSeconds), 1), MAX_RETRY_AFTER_SECONDS);
  }
  const backoff = Math.min(BASE_RETRY_SECONDS * 2 ** (attemptNumber - 1), MAX_RETRY_SECONDS);
  return backoff + Math.floor(random() * 10);
}

export interface StateDecision {
  state: DeliveryState;
  outcome: PublishAttemptOutcome;
  /** User-facing summary stored on the delivery; null when nothing is wrong. */
  lastError: string | null;
  nextRetryAt: Date | null;
}

/**
 * Maps one publish outcome to the delivery's next state. Pure and
 * deterministic except for the injected clock and jitter source.
 *
 * Rules (master plan sections 9.2 and 10.2):
 * - permanent errors are never retried;
 * - transient errors and rate limits wait, until the attempt budget runs out;
 * - an ambiguous outcome is never blindly republished: the delivery waits in
 *   RECONCILIATION_REQUIRED for an idempotent retry with the same key.
 */
/** Whether an account has used up its shared-account allowance. 0 means no cap. */
export function sharedQuotaExceeded(published: number, cap: number): boolean {
  return cap > 0 && published >= cap;
}

export function decideNextState(
  outcome: PublishOutcome,
  attemptNumber: number,
  maxAttempts: number,
  now: Date = new Date(),
  random: () => number = Math.random,
): StateDecision {
  const base = { outcome: outcomeOf(outcome.kind), nextRetryAt: null };
  switch (outcome.kind) {
    case 'PUBLISHED':
      return { ...base, state: 'PUBLISHED', lastError: null };
    case 'PERMANENT_ERROR':
      return { ...base, state: 'FAILED', lastError: outcome.message };
    case 'AMBIGUOUS':
      return { ...base, state: 'RECONCILIATION_REQUIRED', lastError: outcome.message };
    case 'RATE_LIMITED':
    case 'TRANSIENT_ERROR': {
      if (attemptNumber >= maxAttempts) {
        return {
          ...base,
          state: 'FAILED',
          lastError: `${outcome.message} (retry budget of ${maxAttempts} attempts exhausted)`,
        };
      }
      const retryAfter = outcome.kind === 'RATE_LIMITED' ? outcome.retryAfterSeconds : null;
      const delay = retryDelaySeconds(attemptNumber, retryAfter, random);
      return {
        ...base,
        state: 'RETRY_WAITING',
        lastError: outcome.message,
        nextRetryAt: new Date(now.getTime() + delay * 1000),
      };
    }
  }
}

/** States a manual retry may start from. */
export const RETRYABLE_STATES: readonly DeliveryState[] = ['RETRY_WAITING', 'FAILED'];

/** Terminal states: nothing happens to these deliveries without a new publish request. */
export const TERMINAL_STATES: readonly DeliveryState[] = ['PUBLISHED', 'FAILED', 'CANCELLED'];

/** States that block another publish of the same version. */
export const ACTIVE_STATES: readonly DeliveryState[] = [
  'PENDING',
  'IN_PROGRESS',
  'RETRY_WAITING',
  'RECONCILIATION_REQUIRED',
];
