import { useQuery } from '@tanstack/react-query';
import { api, type Platform, type PostStatus } from '../api';
import { computeAnalytics, formatDateTime, PLATFORM_LABELS, PLATFORMS, postTitle } from '../lib';
import { Empty, ErrorBox, Spinner } from '../ui';

const STATUS_ORDER: PostStatus[] = ['DRAFT', 'READY', 'SCHEDULED', 'ARCHIVED'];

function Stat({
  label,
  value,
  tone = '',
}: {
  label: string;
  value: number | string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
      <p className="text-sm text-slate-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${tone}`}>{value}</p>
    </div>
  );
}

function Bars({ rows }: { rows: { label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="flex items-center gap-3 text-sm">
          <span className="w-24 shrink-0 text-slate-600">{r.label}</span>
          <span className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
            <span
              className="block h-full rounded-full bg-indigo-500"
              style={{ width: `${(r.value / max) * 100}%` }}
            />
          </span>
          <span className="w-8 text-end tabular-nums">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

export function Analytics() {
  const posts = useQuery({
    queryKey: ['posts', 'all'],
    queryFn: () => api.listPosts({ pageSize: 100 }),
  });
  if (posts.isPending) return <Spinner />;
  if (posts.isError) return <ErrorBox error={posts.error} onRetry={() => void posts.refetch()} />;
  const a = computeAnalytics(posts.data.items);
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Analytics</h1>
      {a.total === 0 ? (
        <Empty title="Nothing to count yet" hint="Numbers appear once you have posts." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Posts" value={a.total} />
            <Stat label="Scheduled" value={a.byStatus.SCHEDULED} tone="text-indigo-700" />
            <Stat label="Average length" value={`${a.averageLength} chars`} />
            <Stat
              label="Over a platform limit"
              value={a.needsAttention}
              tone={a.needsAttention ? 'text-red-700' : ''}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
              <h2 className="mb-3 font-medium">By status</h2>
              <Bars
                rows={STATUS_ORDER.map((s) => ({
                  label: s.charAt(0) + s.slice(1).toLowerCase(),
                  value: a.byStatus[s],
                }))}
              />
            </section>
            <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
              <h2 className="mb-3 font-medium">By target platform</h2>
              <Bars
                rows={PLATFORMS.map((p: Platform) => ({
                  label: PLATFORM_LABELS[p],
                  value: a.byPlatform[p],
                }))}
              />
            </section>
          </div>
          <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
            <h2 className="mb-3 font-medium">Next scheduled</h2>
            {a.upcoming.length === 0 ? (
              <p className="text-sm text-slate-500">Nothing scheduled.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {a.upcoming.map((p) => (
                  <li key={p.id}>
                    <a
                      href={`#/posts/${p.id}`}
                      className="flex flex-wrap justify-between gap-2 py-2 text-sm hover:underline"
                    >
                      <span dir="auto" className="truncate">
                        {postTitle(p)}
                      </span>
                      <span className="text-slate-500">{formatDateTime(p.scheduledAt)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {posts.data.total > posts.data.items.length && (
            <p className="text-sm text-slate-500">
              Based on the latest {posts.data.items.length} of {posts.data.total} posts.
            </p>
          )}
        </>
      )}
    </div>
  );
}
