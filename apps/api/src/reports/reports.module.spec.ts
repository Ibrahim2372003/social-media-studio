import { buildWeeklySummary, weekStart, type WeeklyCounts } from './reports.module.js';

const base: WeeklyCounts = {
  since: new Date('2026-11-27T00:00:00.000Z'),
  until: new Date('2026-12-04T00:00:00.000Z'),
  postsWritten: 0,
  published: [],
  failed: 0,
  scheduledAhead: 0,
  pendingApproval: 0,
  activeDays: 0,
};

describe('weekStart', () => {
  it('is seven days back at UTC midnight', () => {
    expect(weekStart(new Date('2026-12-04T18:30:00.000Z')).toISOString()).toBe(
      '2026-11-27T00:00:00.000Z',
    );
  });
});

describe('buildWeeklySummary', () => {
  it('says the week was quiet when nothing happened', () => {
    const text = buildWeeklySummary(base);
    expect(text).toContain('Posts written: 0');
    expect(text).toContain('nothing went out this week');
    expect(text).toContain('Scheduled ahead: nothing yet.');
    expect(text).toContain('Quiet week');
  });

  it('counts published posts per platform and skips empty platforms', () => {
    const text = buildWeeklySummary({
      ...base,
      postsWritten: 4,
      published: [
        { platform: 'X', count: 2 },
        { platform: 'LINKEDIN', count: 1 },
        { platform: 'TELEGRAM', count: 0 },
      ],
      activeDays: 3,
    });
    expect(text).toContain('Published: 3 posts (x 2, linkedin 1)');
    expect(text).not.toContain('telegram');
    expect(text).toContain('Published on 3 of the last 7 days.');
  });

  it('uses the singular for one post and mentions failures and approvals', () => {
    const text = buildWeeklySummary({
      ...base,
      postsWritten: 1,
      published: [{ platform: 'X', count: 1 }],
      failed: 2,
      pendingApproval: 1,
      scheduledAhead: 1,
    });
    expect(text).toContain('Published: 1 post (x 1)');
    expect(text).toContain('Failed deliveries: 2');
    expect(text).toContain('Waiting for approval: 1');
    expect(text).toContain('Scheduled ahead: 1 post.');
  });

  it('praises a five-day streak', () => {
    const text = buildWeeklySummary({ ...base, postsWritten: 6, activeDays: 5 });
    expect(text).toContain('Published on 5 of the last 7 days.');
    expect(text).toContain('streak worth keeping');
  });

  it('stays well inside the Telegram limit even with every platform busy', () => {
    const text = buildWeeklySummary({
      ...base,
      postsWritten: 999,
      published: [
        { platform: 'X', count: 999 },
        { platform: 'LINKEDIN', count: 999 },
        { platform: 'FACEBOOK', count: 999 },
        { platform: 'INSTAGRAM', count: 999 },
        { platform: 'TELEGRAM', count: 999 },
      ],
      failed: 999,
      pendingApproval: 999,
      scheduledAhead: 999,
      activeDays: 7,
    });
    expect(text.length).toBeLessThan(1000);
  });
});
