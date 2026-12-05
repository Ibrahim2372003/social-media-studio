import type { Platform, Post, PostStatus } from './api';

export const PLATFORMS: Platform[] = ['X', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'TELEGRAM'];

/** Mirrors PLATFORM_CHAR_LIMITS in the API; the API stays the authority. */
export const PLATFORM_LIMITS: Record<Platform, number> = {
  X: 280,
  LINKEDIN: 3000,
  FACEBOOK: 63206,
  INSTAGRAM: 2200,
  TELEGRAM: 4096,
};

export const PLATFORM_LABELS: Record<Platform, string> = {
  X: 'X',
  LINKEDIN: 'LinkedIn',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  TELEGRAM: 'Telegram',
};

/** Same transitions as the API, used only to decide which buttons to show. */
export const NEXT_STATUSES: Record<PostStatus, PostStatus[]> = {
  DRAFT: ['READY', 'ARCHIVED'],
  // READY can be scheduled straight away or sent for approval first.
  READY: ['DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'ARCHIVED'],
  // Approve, send back for changes, or withdraw the request.
  PENDING_APPROVAL: ['APPROVED', 'DRAFT', 'READY'],
  APPROVED: ['SCHEDULED', 'DRAFT', 'ARCHIVED'],
  SCHEDULED: ['DRAFT', 'READY', 'ARCHIVED'],
  ARCHIVED: ['DRAFT'],
};

export function isEditable(status: PostStatus): boolean {
  return status === 'DRAFT' || status === 'READY';
}

const RTL_CHARS =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHARS = /[A-Za-z\u00C0-\u024F]/;

export type TextDirection = 'rtl' | 'ltr' | 'mixed' | 'none';

/** Which scripts a text uses. `mixed` means both right-to-left and Latin letters appear. */
export function textDirection(text: string): TextDirection {
  const rtl = RTL_CHARS.test(text);
  const ltr = LTR_CHARS.test(text);
  if (rtl && ltr) return 'mixed';
  if (rtl) return 'rtl';
  if (ltr) return 'ltr';
  return 'none';
}

export type DirChoice = 'auto' | 'ltr' | 'rtl';

/**
 * The `dir` attribute for a text block. "auto" lets the browser pick by the
 * first strong letter of each paragraph, which suits mixed Arabic and English.
 */
export function dirAttr(choice: DirChoice): 'auto' | 'ltr' | 'rtl' {
  return choice;
}

/** Number of characters as the API counts them (UTF-16 length, like String.length). */
export function charCount(text: string): number {
  return text.length;
}

export interface LimitStatus {
  platform: Platform;
  limit: number;
  used: number;
  over: boolean;
}

export function limitStatuses(text: string, platforms: Platform[]): LimitStatus[] {
  return platforms.map((platform) => ({
    platform,
    limit: PLATFORM_LIMITS[platform],
    used: charCount(text),
    over: charCount(text) > PLATFORM_LIMITS[platform],
  }));
}

export interface DiffPart {
  kind: 'same' | 'add' | 'remove';
  text: string;
}

/** Word-level diff (longest common subsequence). Whitespace is kept as tokens. */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/(\s+)/).filter((s) => s !== '');
  const b = after.split(/(\s+)/).filter((s) => s !== '');
  if (a.length * b.length > 250_000) {
    return [
      { kind: 'remove', text: before },
      { kind: 'add', text: after },
    ];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      push('remove', a[i++]!);
    } else {
      push('add', b[j++]!);
    }
  }
  while (i < a.length) push('remove', a[i++]!);
  while (j < b.length) push('add', b[j++]!);
  return parts;
}

export interface Analytics {
  total: number;
  byStatus: Record<PostStatus, number>;
  byPlatform: Record<Platform, number>;
  upcoming: Post[];
  averageLength: number;
  needsAttention: number;
}

/** Basic numbers computed on the client from the loaded posts. */
export function computeAnalytics(posts: Post[], now: Date = new Date()): Analytics {
  const byStatus: Record<PostStatus, number> = {
    DRAFT: 0,
    READY: 0,
    PENDING_APPROVAL: 0,
    APPROVED: 0,
    SCHEDULED: 0,
    ARCHIVED: 0,
  };
  const byPlatform = Object.fromEntries(PLATFORMS.map((p) => [p, 0])) as Record<Platform, number>;
  let chars = 0;
  let needsAttention = 0;
  for (const post of posts) {
    byStatus[post.status]++;
    for (const p of post.targetPlatforms) byPlatform[p]++;
    const content = post.currentVersion?.content ?? '';
    chars += content.length;
    const tooLong = post.targetPlatforms.some((p) => content.length > PLATFORM_LIMITS[p]);
    if (tooLong && post.status !== 'ARCHIVED') needsAttention++;
  }
  const upcoming = posts
    .filter((p) => p.status === 'SCHEDULED' && p.scheduledAt && new Date(p.scheduledAt) > now)
    .sort((x, y) => new Date(x.scheduledAt!).getTime() - new Date(y.scheduledAt!).getTime())
    .slice(0, 5);
  return {
    total: posts.length,
    byStatus,
    byPlatform,
    upcoming,
    averageLength: posts.length ? Math.round(chars / posts.length) : 0,
    needsAttention,
  };
}

/** Value for an <input type="datetime-local"> (local time) from an ISO string. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '';
  // A fixed order and a 24-hour clock. A locale-formatted date comes back as an
  // RTL string in an Arabic browser, and its pieces then reorder inside a
  // left-to-right line ("04, 1:22 ,2026/12/" instead of 2026-12-04 01:22).
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function postTitle(post: Post): string {
  const text = (post.currentVersion?.content ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return '(empty draft)';
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export interface CalendarDay {
  /** Local date key, yyyy-mm-dd. */
  key: string;
  /** Day of month. */
  day: number;
  /** False for the leading/trailing days that belong to the neighbour month. */
  inMonth: boolean;
  isToday: boolean;
}

function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Six weeks of days covering the month, Monday first. Always 42 cells so the
 * grid does not jump between months.
 */
export function monthGrid(year: number, month: number, now: Date = new Date()): CalendarDay[][] {
  const first = new Date(year, month, 1);
  const mondayOffset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - mondayOffset);
  const todayKey = dayKey(now);
  const weeks: CalendarDay[][] = [];
  for (let w = 0; w < 6; w++) {
    const week: CalendarDay[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      const key = dayKey(date);
      week.push({
        key,
        day: date.getDate(),
        inMonth: date.getMonth() === month,
        isToday: key === todayKey,
      });
    }
    weeks.push(week);
  }
  return weeks;
}

/** Local yyyy-mm-dd key for an ISO timestamp. */
export function localDayKey(iso: string): string {
  return dayKey(new Date(iso));
}

/** Posts with a scheduled time, grouped by local day. */
export function postsByDay(posts: Post[]): Map<string, Post[]> {
  const map = new Map<string, Post[]>();
  for (const post of posts) {
    if (!post.scheduledAt) continue;
    const key = localDayKey(post.scheduledAt);
    const list = map.get(key) ?? [];
    list.push(post);
    map.set(key, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => new Date(a.scheduledAt!).getTime() - new Date(b.scheduledAt!).getTime());
  }
  return map;
}

/** Same time of day, new calendar day (local). */
export function moveToDay(iso: string, targetKey: string): string {
  const source = new Date(iso);
  const [y, m, d] = targetKey.split('-').map(Number);
  const moved = new Date(y!, m! - 1, d!, source.getHours(), source.getMinutes(), 0, 0);
  return moved.toISOString();
}

export function monthLabel(year: number, month: number): string {
  return new Date(year, month, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
}

export interface BestTime {
  hour: number;
  minute: number;
  /** "history" when it comes from the user's own scheduled times. */
  basis: 'history' | 'default';
  samples: number;
}

/**
 * Suggested posting time: the most common hour among the user's own scheduled
 * posts once there are at least three, otherwise a neutral 10:00 default.
 */
export function bestPublishTime(posts: Post[]): BestTime {
  const hours = posts.filter((p) => p.scheduledAt).map((p) => new Date(p.scheduledAt!).getHours());
  if (hours.length < 3) return { hour: 10, minute: 0, basis: 'default', samples: hours.length };
  const counts = new Map<number, number>();
  for (const h of hours) counts.set(h, (counts.get(h) ?? 0) + 1);
  let best = hours[0]!;
  let bestCount = 0;
  for (const [hour, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (count > bestCount) {
      best = hour;
      bestCount = count;
    }
  }
  return { hour: best, minute: 0, basis: 'history', samples: hours.length };
}

/** Next occurrence of hour:minute, today if still ahead, else tomorrow. */
export function nextSlot(hour: number, minute: number, now: Date = new Date()): string {
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return toLocalInput(at.toISOString());
}

export function newIdempotencyKey(): string {
  return `ui-${crypto.randomUUID()}`;
}

export function parseRoute(hash: string): { name: string; id?: string } {
  const parts = hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean);
  if (parts[0] === 'posts' && parts[1]) return { name: 'workspace', id: parts[1] };
  if (parts[0] === 'posts') return { name: 'posts' };
  if (parts[0] === 'campaigns') return { name: 'campaigns' };
  if (parts[0] === 'analytics') return { name: 'analytics' };
  if (parts[0] === 'calendar') return { name: 'calendar' };
  if (parts[0] === 'templates') return { name: 'templates' };
  if (parts[0] === 'guide') return { name: 'guide' };
  if (parts[0] === 'connections') return { name: 'connections' };
  return { name: 'home' };
}
