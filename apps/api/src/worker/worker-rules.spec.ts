import { delayUntil, jobIdFor } from './worker-rules.js';

describe('worker rules', () => {
  it('builds deterministic job ids without colons', () => {
    const due = new Date('2026-12-02T10:00:00Z');
    expect(jobIdFor('abc', 2, due)).toBe(jobIdFor('abc', 2, due));
    expect(jobIdFor('abc', 2, due)).not.toBe(jobIdFor('abc', 3, due));
    expect(jobIdFor('abc', 2, due)).not.toContain(':');
    expect(jobIdFor('abc', 0, null)).toBe('delivery-abc-0-0');
  });

  it('computes a non-negative delay', () => {
    const now = new Date('2026-12-02T10:00:00Z');
    expect(delayUntil(null, now)).toBe(0);
    expect(delayUntil(new Date('2026-12-02T09:00:00Z'), now)).toBe(0);
    expect(delayUntil(new Date('2026-12-02T10:00:30Z'), now)).toBe(30_000);
  });
});
