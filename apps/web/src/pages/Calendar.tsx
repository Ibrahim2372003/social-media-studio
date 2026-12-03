import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Post } from '../api';
import {
  formatDateTime,
  monthGrid,
  monthLabel,
  moveToDay,
  PLATFORM_LABELS,
  postsByDay,
  postTitle,
} from '../lib';
import { btnGhost, Empty, ErrorBox, Spinner } from '../ui';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Monthly grid of scheduled posts; drag a post to another day to reschedule it. */
export function Calendar() {
  const qc = useQueryClient();
  const today = new Date();
  const [cursor, setCursor] = useState({ year: today.getFullYear(), month: today.getMonth() });
  const [dragging, setDragging] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const posts = useQuery({
    queryKey: ['calendar-posts'],
    queryFn: () => api.listPosts({ pageSize: 100 }),
  });

  const reschedule = useMutation({
    mutationFn: ({ id, dayKey }: { id: string; dayKey: string }) => {
      const post = posts.data?.items.find((p) => p.id === id);
      if (!post?.scheduledAt) throw new Error('Only scheduled posts can be moved.');
      return api.changeStatus(id, {
        status: 'SCHEDULED',
        scheduledAt: moveToDay(post.scheduledAt, dayKey),
      });
    },
    onSuccess: (updated) => {
      setNotice(`Moved to ${formatDateTime(updated.scheduledAt)}.`);
      void qc.invalidateQueries({ queryKey: ['calendar-posts'] });
      void qc.invalidateQueries({ queryKey: ['posts'] });
    },
  });

  const weeks = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);
  const byDay = useMemo(() => postsByDay(posts.data?.items ?? []), [posts.data]);
  const monthCount = useMemo(() => {
    let count = 0;
    for (const week of weeks) {
      for (const day of week) {
        if (day.inMonth) count += byDay.get(day.key)?.length ?? 0;
      }
    }
    return count;
  }, [weeks, byDay]);

  function shift(delta: number) {
    const next = new Date(cursor.year, cursor.month + delta, 1);
    setCursor({ year: next.getFullYear(), month: next.getMonth() });
    setNotice(null);
  }

  function drop(dayKey: string) {
    if (!dragging) return;
    const id = dragging;
    setDragging(null);
    reschedule.mutate({ id, dayKey });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="me-auto">
          <h1 className="text-xl font-semibold">Calendar</h1>
          <p className="mt-1 text-sm text-slate-500">
            {monthLabel(cursor.year, cursor.month)} · {monthCount} scheduled{' '}
            {monthCount === 1 ? 'post' : 'posts'} · drag a post to another day to reschedule it
          </p>
        </div>
        <button
          type="button"
          className={btnGhost}
          onClick={() => shift(-1)}
          aria-label="Previous month"
        >
          ←
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={() => setCursor({ year: today.getFullYear(), month: today.getMonth() })}
        >
          Today
        </button>
        <button type="button" className={btnGhost} onClick={() => shift(1)} aria-label="Next month">
          →
        </button>
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {notice}
        </p>
      )}
      {reschedule.isError && <ErrorBox error={reschedule.error} />}
      {posts.isPending && <Spinner />}
      {posts.isError && <ErrorBox error={posts.error} onRetry={() => void posts.refetch()} />}

      {posts.isSuccess && (
        <div className="overflow-x-auto">
          <div className="min-w-[720px] overflow-hidden rounded-xl bg-white ring-1 ring-slate-200">
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-xs font-medium uppercase tracking-wide text-slate-500">
              {WEEKDAYS.map((w) => (
                <div key={w} className="px-2 py-2">
                  {w}
                </div>
              ))}
            </div>
            {weeks.map((week, wi) => (
              <div key={wi} className="grid grid-cols-7 border-b border-slate-100 last:border-b-0">
                {week.map((day) => {
                  const dayPosts = byDay.get(day.key) ?? [];
                  return (
                    <div
                      key={day.key}
                      data-day={day.key}
                      onDragOver={(e) => {
                        if (dragging) e.preventDefault();
                      }}
                      onDrop={() => drop(day.key)}
                      className={`min-h-[104px] border-e border-slate-100 p-1.5 last:border-e-0 ${
                        day.inMonth ? 'bg-white' : 'bg-slate-50/60'
                      }`}
                    >
                      <p
                        className={`mb-1 text-xs ${
                          day.isToday
                            ? 'inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 font-semibold text-white'
                            : day.inMonth
                              ? 'text-slate-600'
                              : 'text-slate-400'
                        }`}
                      >
                        {day.day}
                      </p>
                      <ul className="space-y-1">
                        {dayPosts.map((post: Post) => (
                          <li key={post.id}>
                            <a
                              href={`#/posts/${post.id}`}
                              draggable
                              onDragStart={() => setDragging(post.id)}
                              onDragEnd={() => setDragging(null)}
                              title={`${postTitle(post)} · ${formatDateTime(post.scheduledAt)}`}
                              className="block cursor-grab rounded-md border border-indigo-100 bg-indigo-50 px-1.5 py-1 text-[11px] leading-snug text-indigo-900 hover:border-indigo-300"
                            >
                              <span className="line-clamp-2" dir="auto">
                                {postTitle(post)}
                              </span>
                              <span className="mt-0.5 block text-[10px] text-indigo-700/80">
                                {new Date(post.scheduledAt!).toLocaleTimeString(undefined, {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                                {post.targetPlatforms.length > 0 &&
                                  ` · ${post.targetPlatforms.map((p) => PLATFORM_LABELS[p]).join(', ')}`}
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {posts.isSuccess && posts.data.items.every((p) => !p.scheduledAt) && (
        <Empty
          title="Nothing scheduled yet"
          hint="Schedule a post from the writing workspace and it will appear here; then drag it to another day to move it."
        />
      )}

      <p className="text-sm text-slate-500">
        Only scheduled posts appear on the calendar. A post that is already publishing cannot be
        moved - open it to see its deliveries.
      </p>
    </div>
  );
}
