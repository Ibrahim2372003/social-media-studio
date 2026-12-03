import { describe, expect, it } from 'vitest';
import type { Post } from './api';
import {
  computeAnalytics,
  NEXT_STATUSES,
  limitStatuses,
  bestPublishTime,
  monthGrid,
  monthLabel,
  moveToDay,
  nextSlot,
  parseRoute,
  postsByDay,
  postTitle,
  textDirection,
  toLocalInput,
  wordDiff,
} from './lib';

function post(over: Partial<Post> & { content?: string }): Post {
  const { content = 'hello', ...rest } = over;
  return {
    id: 'p1',
    campaignId: null,
    status: 'DRAFT',
    targetPlatforms: [],
    scheduledAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    currentVersion: {
      id: 'v1',
      postId: 'p1',
      number: 1,
      content,
      source: 'USER',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    ...rest,
  };
}

describe('textDirection', () => {
  it('detects Arabic, English, mixed and neither', () => {
    expect(textDirection('مرحبا بالعالم')).toBe('rtl');
    expect(textDirection('Hello world')).toBe('ltr');
    expect(textDirection('أطلقنا Social Media Studio اليوم')).toBe('mixed');
    expect(textDirection('123 !!!')).toBe('none');
  });
});

describe('limitStatuses', () => {
  it('flags only the platforms whose limit is exceeded', () => {
    const text = 'a'.repeat(300);
    const result = limitStatuses(text, ['X', 'LINKEDIN']);
    expect(result.find((r) => r.platform === 'X')).toMatchObject({ limit: 280, over: true });
    expect(result.find((r) => r.platform === 'LINKEDIN')?.over).toBe(false);
  });
});

describe('wordDiff', () => {
  it('marks additions and removals and keeps unchanged words', () => {
    const parts = wordDiff('the cat sat', 'the dog sat');
    expect(parts.filter((p) => p.kind === 'remove').map((p) => p.text.trim())).toEqual(['cat']);
    expect(parts.filter((p) => p.kind === 'add').map((p) => p.text.trim())).toEqual(['dog']);
    expect(parts.map((p) => p.text).join('')).toContain('the');
  });

  it('rebuilds both texts from the parts', () => {
    const before = 'مرحبا  بالعالم   اليوم';
    const after = 'مرحبا بالعالم الجديد';
    const parts = wordDiff(before, after);
    const rebuiltBefore = parts
      .filter((p) => p.kind !== 'add')
      .map((p) => p.text)
      .join('');
    const rebuiltAfter = parts
      .filter((p) => p.kind !== 'remove')
      .map((p) => p.text)
      .join('');
    expect(rebuiltBefore.replace(/\s+/g, ' ')).toBe(before.replace(/\s+/g, ' '));
    expect(rebuiltAfter.replace(/\s+/g, ' ')).toBe(after.replace(/\s+/g, ' '));
  });

  it('returns no changes for equal text', () => {
    expect(wordDiff('same text', 'same text').every((p) => p.kind === 'same')).toBe(true);
  });
});

describe('NEXT_STATUSES', () => {
  it('walks the approval round and keeps scheduling behind approval', () => {
    expect(NEXT_STATUSES.READY).toContain('PENDING_APPROVAL');
    expect(NEXT_STATUSES.PENDING_APPROVAL).toEqual(
      expect.arrayContaining(['APPROVED', 'DRAFT', 'READY']),
    );
    expect(NEXT_STATUSES.APPROVED).toContain('SCHEDULED');
    // A pending post cannot jump straight to scheduling.
    expect(NEXT_STATUSES.PENDING_APPROVAL).not.toContain('SCHEDULED');
    expect(NEXT_STATUSES.DRAFT).not.toContain('PENDING_APPROVAL');
  });
});

describe('computeAnalytics', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  it('counts statuses, platforms, upcoming posts and over-limit posts', () => {
    const posts = [
      post({
        id: 'a',
        status: 'SCHEDULED',
        scheduledAt: '2026-06-03T10:00:00.000Z',
        targetPlatforms: ['X'],
      }),
      post({
        id: 'b',
        status: 'SCHEDULED',
        scheduledAt: '2026-06-02T10:00:00.000Z',
        targetPlatforms: ['TELEGRAM'],
      }),
      post({ id: 'c', status: 'SCHEDULED', scheduledAt: '2026-05-01T10:00:00.000Z' }),
      post({ id: 'd', status: 'DRAFT', content: 'x'.repeat(400), targetPlatforms: ['X'] }),
      post({ id: 'e', status: 'ARCHIVED', content: 'x'.repeat(400), targetPlatforms: ['X'] }),
    ];
    const a = computeAnalytics(posts, now);
    expect(a.total).toBe(5);
    expect(a.byStatus).toMatchObject({ SCHEDULED: 3, DRAFT: 1, ARCHIVED: 1 });
    expect(a.byPlatform.X).toBe(3);
    expect(a.upcoming.map((p) => p.id)).toEqual(['b', 'a']);
    expect(a.needsAttention).toBe(1);
  });

  it('handles no posts', () => {
    expect(computeAnalytics([], now)).toMatchObject({ total: 0, averageLength: 0, upcoming: [] });
  });
});

describe('small helpers', () => {
  it('parses routes, ignoring a query string', () => {
    expect(parseRoute('#/posts/abc')).toEqual({ name: 'workspace', id: 'abc' });
    expect(parseRoute('#/posts?campaign=1')).toEqual({ name: 'posts' });
    expect(parseRoute('#/campaigns')).toEqual({ name: 'campaigns' });
    expect(parseRoute('#/calendar')).toEqual({ name: 'calendar' });
    expect(parseRoute('#/templates')).toEqual({ name: 'templates' });
    expect(parseRoute('')).toEqual({ name: 'home' });
  });

  it('shortens long titles and names empty drafts', () => {
    expect(postTitle(post({ content: '   ' }))).toBe('(empty draft)');
    expect(postTitle(post({ content: 'a'.repeat(100) })).length).toBe(81);
  });

  it('formats a local datetime input value', () => {
    expect(toLocalInput(null)).toBe('');
    expect(toLocalInput('2026-06-01T10:30:00.000Z')).toMatch(/^2026-06-01T\d\d:30$/);
  });
});

describe('calendar helpers', () => {
  it('builds six weeks starting on Monday and marks the month', () => {
    // December 2026 starts on a Tuesday.
    const weeks = monthGrid(2026, 11, new Date(2026, 11, 3));
    expect(weeks).toHaveLength(6);
    expect(weeks[0]!.map((d) => d.key)).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(weeks[0]![0]!.inMonth).toBe(false);
    expect(weeks[0]![1]!.inMonth).toBe(true);
    expect(weeks[0]![3]!.isToday).toBe(true);
  });

  it('groups scheduled posts by local day and sorts by time', () => {
    const late = post({ scheduledAt: '2026-12-03T18:00:00.000Z' });
    const early = post({ scheduledAt: '2026-12-03T06:00:00.000Z' });
    const undated = post({ scheduledAt: null });
    const map = postsByDay([late, early, undated]);
    const day = map.get('2026-12-03')!;
    expect(day.map((p) => p.id)).toEqual([early.id, late.id]);
    expect([...map.keys()]).toHaveLength(1);
  });

  it('moves a post to another day keeping its local time', () => {
    const iso = new Date('2026-12-03T09:15:00').toISOString();
    const moved = new Date(moveToDay(iso, '2026-12-10'));
    expect(moved.getFullYear()).toBe(2026);
    expect(moved.getMonth()).toBe(11);
    expect(moved.getDate()).toBe(10);
    expect(moved.getHours()).toBe(9);
    expect(moved.getMinutes()).toBe(15);
  });

  it('labels a month with its name and year', () => {
    expect(monthLabel(2026, 11)).toMatch(/December 2026/);
  });
});

describe('best time suggestions', () => {
  it('defaults to 10:00 until there are three scheduled posts', () => {
    const two = [
      post({ scheduledAt: '2026-12-03T07:00:00' }),
      post({ scheduledAt: '2026-12-04T07:00:00' }),
    ];
    expect(bestPublishTime(two)).toMatchObject({ hour: 10, basis: 'default', samples: 2 });
  });

  it('follows the most common hour once there is history, earliest hour on a tie', () => {
    const many = [
      post({ scheduledAt: '2026-12-03T18:00:00' }),
      post({ scheduledAt: '2026-12-04T18:00:00' }),
      post({ scheduledAt: '2026-12-05T09:00:00' }),
    ];
    expect(bestPublishTime(many)).toMatchObject({ hour: 18, basis: 'history', samples: 3 });
    const tie = [
      post({ scheduledAt: '2026-12-03T09:00:00' }),
      post({ scheduledAt: '2026-12-04T20:00:00' }),
      post({ scheduledAt: '2026-12-05T09:00:00' }),
      post({ scheduledAt: '2026-12-06T20:00:00' }),
    ];
    expect(bestPublishTime(tie).hour).toBe(9);
  });

  it('nextSlot always returns a future local datetime value', () => {
    const now = new Date(2026, 11, 3, 12, 0);
    expect(nextSlot(18, 0, now)).toBe('2026-12-03T18:00');
    expect(nextSlot(9, 0, now)).toBe('2026-12-04T09:00');
  });
});
