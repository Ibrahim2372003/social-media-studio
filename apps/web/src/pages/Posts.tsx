import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type PostStatus } from '../api';
import { formatDateTime, PLATFORM_LABELS, postTitle } from '../lib';
import { Badge, btnPrimary, Empty, ErrorBox, inputCls, Pager, Spinner } from '../ui';

const PAGE_SIZE = 20;

const STATUSES: (PostStatus | '')[] = [
  '',
  'DRAFT',
  'READY',
  'PENDING_APPROVAL',
  'APPROVED',
  'SCHEDULED',
  'ARCHIVED',
];

function campaignFromHash(): string {
  const m = /[?&]campaign=([^&]+)/.exec(window.location.hash);
  return m ? decodeURIComponent(m[1]!) : '';
}

export function Posts() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<PostStatus | ''>('');
  const [search, setSearch] = useState('');
  const [campaignId, setCampaignId] = useState(campaignFromHash);
  const [page, setPage] = useState(1);

  // Changing any filter goes back to the first page.
  useEffect(() => setPage(1), [status, search, campaignId]);

  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api.listCampaigns() });
  const posts = useQuery({
    queryKey: ['posts', { status, search, campaignId, page }],
    queryFn: () =>
      api.listPosts({
        status: status || undefined,
        q: search.trim() || undefined,
        campaignId: campaignId || undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
  });
  const campaignName = (id: string | null) => campaigns.data?.items.find((c) => c.id === id)?.name;

  const create = useMutation({
    mutationFn: () => api.createPost({ content: '', ...(campaignId ? { campaignId } : {}) }),
    onSuccess: (post) => {
      void qc.invalidateQueries({ queryKey: ['posts'] });
      window.location.hash = `#/posts/${post.id}`;
    },
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="me-auto text-xl font-semibold">Posts</h1>
        <button
          type="button"
          className={btnPrimary}
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? 'Creating…' : 'New post'}
        </button>
      </div>
      {create.isError && <ErrorBox error={create.error} />}

      <div className="grid gap-3 sm:grid-cols-3">
        <input
          className={inputCls}
          type="search"
          placeholder="Search posts"
          aria-label="Search posts"
          dir="auto"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className={inputCls}
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value as PostStatus | '')}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s ? s.replace(/_/g, ' ').toLowerCase() : 'All statuses'}
            </option>
          ))}
        </select>
        <select
          className={inputCls}
          aria-label="Campaign"
          value={campaignId}
          onChange={(e) => setCampaignId(e.target.value)}
        >
          <option value="">All campaigns</option>
          {campaigns.data?.items.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {posts.isPending && <Spinner />}
      {posts.isError && <ErrorBox error={posts.error} onRetry={() => void posts.refetch()} />}
      {posts.isSuccess && posts.data.items.length === 0 && (
        <Empty
          title={status || search || campaignId ? 'No posts match these filters' : 'No posts yet'}
          hint={
            status || search || campaignId
              ? 'Clear a filter to see more.'
              : 'Start a draft and write it in the workspace.'
          }
          action={
            !(status || search || campaignId) && (
              <button type="button" className={btnPrimary} onClick={() => create.mutate()}>
                Write your first post
              </button>
            )
          }
        />
      )}
      {posts.isSuccess && posts.data.items.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-xl bg-white ring-1 ring-slate-200">
          {posts.data.items.map((p) => (
            <li key={p.id}>
              <a
                href={`#/posts/${p.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4 hover:bg-slate-50"
              >
                <span className="min-w-0 flex-1 basis-64 truncate font-medium" dir="auto">
                  {postTitle(p)}
                </span>
                <Badge value={p.status} />
                <span className="text-xs text-slate-500">
                  {p.targetPlatforms.length
                    ? p.targetPlatforms.map((x) => PLATFORM_LABELS[x]).join(', ')
                    : 'No platform'}
                </span>
                {p.status === 'SCHEDULED' && p.scheduledAt && (
                  <span className="text-xs text-indigo-700">{formatDateTime(p.scheduledAt)}</span>
                )}
                {campaignName(p.campaignId) && (
                  <span className="text-xs text-slate-400">{campaignName(p.campaignId)}</span>
                )}
              </a>
            </li>
          ))}
        </ul>
      )}
      {posts.isSuccess && (
        <Pager page={page} pageSize={PAGE_SIZE} total={posts.data.total} onPage={setPage} />
      )}
    </div>
  );
}
