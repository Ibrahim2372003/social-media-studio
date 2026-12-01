import { decideNextState, outcomeOf, retryDelaySeconds } from './delivery-rules.js';
import { PublishOutcome } from './publisher.js';

describe('delivery rules', () => {
  describe('outcomeOf', () => {
    it('maps outcome kinds to attempt outcomes', () => {
      expect(outcomeOf('PUBLISHED')).toBe('SUCCESS');
      expect(outcomeOf('RATE_LIMITED')).toBe('RATE_LIMITED');
      expect(outcomeOf('TRANSIENT_ERROR')).toBe('TRANSIENT_ERROR');
      expect(outcomeOf('PERMANENT_ERROR')).toBe('PERMANENT_ERROR');
      expect(outcomeOf('AMBIGUOUS')).toBe('AMBIGUOUS');
    });
  });

  describe('retryDelaySeconds', () => {
    it('doubles the backoff per attempt and caps it', () => {
      const noJitter = () => 0;
      expect(retryDelaySeconds(1, null, noJitter)).toBe(30);
      expect(retryDelaySeconds(2, null, noJitter)).toBe(60);
      expect(retryDelaySeconds(3, null, noJitter)).toBe(120);
      expect(retryDelaySeconds(10, null, noJitter)).toBe(900);
    });

    it('adds a bounded jitter', () => {
      const maxJitter = () => 0.9999;
      expect(retryDelaySeconds(1, null, maxJitter)).toBe(39);
    });

    it('honors Retry-After over the backoff and caps it at one hour', () => {
      expect(retryDelaySeconds(1, 45, () => 0)).toBe(45);
      expect(retryDelaySeconds(1, 7200, () => 0)).toBe(3600);
      expect(retryDelaySeconds(1, 0, () => 0)).toBe(1);
    });
  });

  describe('decideNextState', () => {
    const now = new Date('2026-12-01T12:00:00Z');

    it('publishes cleanly', () => {
      const outcome: PublishOutcome = { kind: 'PUBLISHED', remoteId: 'r1', httpStatus: 201 };
      expect(decideNextState(outcome, 1, 5, now)).toEqual({
        state: 'PUBLISHED',
        outcome: 'SUCCESS',
        lastError: null,
        nextRetryAt: null,
      });
    });

    it('fails permanent errors immediately, whatever the budget', () => {
      const outcome: PublishOutcome = {
        kind: 'PERMANENT_ERROR',
        message: 'rejected',
        httpStatus: 422,
      };
      const decision = decideNextState(outcome, 1, 5, now);
      expect(decision.state).toBe('FAILED');
      expect(decision.nextRetryAt).toBeNull();
    });

    it('sends ambiguous outcomes to reconciliation, never to a blind retry', () => {
      const outcome: PublishOutcome = { kind: 'AMBIGUOUS', message: 'timeout', httpStatus: null };
      const decision = decideNextState(outcome, 1, 5, now);
      expect(decision.state).toBe('RECONCILIATION_REQUIRED');
      expect(decision.nextRetryAt).toBeNull();
    });

    it('waits out transient errors with backoff while budget remains', () => {
      const outcome: PublishOutcome = { kind: 'TRANSIENT_ERROR', message: 'boom', httpStatus: 503 };
      const decision = decideNextState(outcome, 1, 5, now, () => 0);
      expect(decision.state).toBe('RETRY_WAITING');
      expect(decision.nextRetryAt).toEqual(new Date(now.getTime() + 30_000));
    });

    it('honors Retry-After on rate limits', () => {
      const outcome: PublishOutcome = {
        kind: 'RATE_LIMITED',
        message: 'slow down',
        httpStatus: 429,
        retryAfterSeconds: 60,
      };
      const decision = decideNextState(outcome, 2, 5, now, () => 0);
      expect(decision.state).toBe('RETRY_WAITING');
      expect(decision.nextRetryAt).toEqual(new Date(now.getTime() + 60_000));
    });

    it('fails when the retry budget is exhausted', () => {
      const outcome: PublishOutcome = { kind: 'TRANSIENT_ERROR', message: 'boom', httpStatus: 503 };
      const decision = decideNextState(outcome, 5, 5, now);
      expect(decision.state).toBe('FAILED');
      expect(decision.lastError).toContain('exhausted');
      expect(decision.nextRetryAt).toBeNull();
    });
  });
});
