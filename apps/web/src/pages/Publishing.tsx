import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Post } from '../api';
import {
  bestPublishTime,
  formatDateTime,
  NEXT_STATUSES,
  newIdempotencyKey,
  nextSlot,
  PLATFORM_LABELS,
  toLocalInput,
} from '../lib';
import { Badge, btnGhost, btnPrimary, ErrorBox, inputCls, Spinner } from '../ui';

export function Publishing({
  post,
  dirty,
  onChange,
}: {
  post: Post;
  dirty: boolean;
  onChange: (p?: Post) => void;
}) {
  const qc = useQueryClient();
  // An approved post has no scheduledAt yet, and an empty datetime field looks
  // broken: start at the next full hour so the control always has a value.
  const [when, setWhen] = useState(
    () => toLocalInput(post.scheduledAt) || nextSlot(new Date().getHours() + 1, 0),
  );
  const [note, setNote] = useState('');
  const keyRef = useRef<{ versionId: string; key: string } | null>(null);
  const versionId = post.currentVersion?.id ?? '';

  const recent = useQuery({
    queryKey: ['best-time-posts'],
    queryFn: () => api.listPosts({ pageSize: 100 }),
    staleTime: 60_000,
  });
  const best = recent.data ? bestPublishTime(recent.data.items) : null;

  const deliveries = useQuery({
    queryKey: ['deliveries', post.id],
    queryFn: () => api.listDeliveries(post.id),
    refetchInterval: (q) =>
      q.state.data?.some(
        (d) => d.state === 'PENDING' || d.state === 'IN_PROGRESS' || d.state === 'RETRY_WAITING',
      )
        ? 5000
        : false,
  });

  const status = useMutation({
    mutationFn: (body: { status: Post['status']; scheduledAt?: string; note?: string }) =>
      api.changeStatus(post.id, body),
    onSuccess: onChange,
  });
  const publish = useMutation({
    mutationFn: () => {
      // One key per version: pressing the button again after a network error replays the same request.
      if (keyRef.current?.versionId !== versionId)
        keyRef.current = { versionId, key: newIdempotencyKey() };
      return api.publish(post.id, keyRef.current.key);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['deliveries', post.id] });
    },
  });
  const fix = useMutation({
    mutationFn: (a: { id: string; kind: 'retry' | 'reconcile' }) =>
      a.kind === 'retry' ? api.retryDelivery(a.id) : api.reconcileDelivery(a.id),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['deliveries', post.id] }),
  });

  const next = NEXT_STATUSES[post.status];
  const canPublish =
    (post.status === 'READY' || post.status === 'APPROVED' || post.status === 'SCHEDULED') &&
    !dirty;
  // The same target status means different things inside an approval round.
  function label(to: Post['status']): string {
    if (to === 'PENDING_APPROVAL') return 'Request approval';
    if (to === 'APPROVED') return 'Approve';
    if (post.status === 'PENDING_APPROVAL' && to === 'DRAFT') return 'Request changes';
    if (post.status === 'PENDING_APPROVAL' && to === 'READY') return 'Withdraw';
    const base: Record<Post['status'], string> = {
      DRAFT: 'Back to draft',
      READY: 'Mark ready',
      PENDING_APPROVAL: 'Request approval',
      APPROVED: 'Approve',
      SCHEDULED: 'Schedule',
      ARCHIVED: 'Archive',
    };
    return base[to];
  }

  return (
    <section
      className="rounded-xl bg-white p-4 ring-1 ring-slate-200"
      aria-label="Scheduling and publication"
    >
      <h2 className="mb-2 font-medium">Scheduling and publication</h2>
      {dirty && (
        <p className="mb-2 text-xs text-slate-500">
          Save your changes before changing status or publishing.
        </p>
      )}
      {post.status === 'SCHEDULED' && post.scheduledAt && (
        <p className="mb-2 text-sm text-indigo-700">
          Scheduled for{' '}
          <span dir="ltr" className="inline-block">
            {formatDateTime(post.scheduledAt)}
          </span>
        </p>
      )}
      {post.status === 'PENDING_APPROVAL' && post.approvalRequestedAt && (
        <p className="mb-2 text-sm text-amber-700">
          Waiting for approval since{' '}
          <span dir="ltr" className="inline-block">
            {formatDateTime(post.approvalRequestedAt)}
          </span>
        </p>
      )}
      {post.status === 'APPROVED' && post.approvedAt && (
        <p className="mb-2 text-sm text-teal-700">
          Approved{' '}
          <span dir="ltr" className="inline-block">
            {formatDateTime(post.approvedAt)}
          </span>
        </p>
      )}
      {post.approvalNote && (
        <p className="mb-2 text-xs text-slate-600">Reviewer note: {post.approvalNote}</p>
      )}
      {(post.status === 'READY' || post.status === 'PENDING_APPROVAL') && (
        <label className="mb-2 block text-xs text-slate-500">
          Note for the reviewer (optional)
          <input
            className={`${inputCls} mt-1`}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              post.status === 'PENDING_APPROVAL'
                ? 'What needs to change, or why it is approved'
                : 'Anything the reviewer should know'
            }
          />
        </label>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {next
          .filter((s) => s !== 'SCHEDULED')
          .map((s) => (
            <button
              key={s}
              type="button"
              className={btnGhost}
              disabled={dirty || status.isPending}
              onClick={() => status.mutate({ status: s, note: note.trim() || undefined })}
            >
              {label(s)}
            </button>
          ))}
        {next.includes('SCHEDULED') && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-slate-500">
              Publish at
              <input
                type="datetime-local"
                className={`${inputCls} mt-1 w-auto`}
                value={when}
                onChange={(e) => setWhen(e.target.value)}
              />
            </label>
            {best && (
              <p className="basis-full text-xs text-slate-500">
                Best time {String(best.hour).padStart(2, '0')}:00{' '}
                {best.basis === 'history'
                  ? `(from your last ${best.samples} scheduled posts)`
                  : '(default; schedule a few posts and this follows your habit)'}{' '}
                <button
                  type="button"
                  className="font-medium text-indigo-700 underline"
                  onClick={() => setWhen(nextSlot(best.hour, best.minute))}
                >
                  Use
                </button>
              </p>
            )}
            <button
              type="button"
              className={btnGhost}
              disabled={dirty || !when || status.isPending}
              onClick={() =>
                status.mutate({ status: 'SCHEDULED', scheduledAt: new Date(when).toISOString() })
              }
            >
              Schedule
            </button>
          </div>
        )}
        <button
          type="button"
          className={`${btnPrimary} ms-auto`}
          disabled={!canPublish || publish.isPending}
          onClick={() => publish.mutate()}
        >
          {publish.isPending ? 'Publishing…' : 'Publish now'}
        </button>
      </div>
      {status.isError && (
        <div className="mt-3">
          <ErrorBox error={status.error} />
        </div>
      )}
      {publish.isError && (
        <div className="mt-3">
          <ErrorBox error={publish.error} />
        </div>
      )}
      {fix.isError && (
        <div className="mt-3">
          <ErrorBox error={fix.error} />
        </div>
      )}

      <h3 className="mb-2 mt-4 text-sm font-medium">Publication status</h3>
      {deliveries.isPending && <Spinner />}
      {deliveries.isError && (
        <ErrorBox error={deliveries.error} onRetry={() => void deliveries.refetch()} />
      )}
      {deliveries.isSuccess && deliveries.data.length === 0 && (
        <p className="text-sm text-slate-500">Not published yet.</p>
      )}
      {deliveries.isSuccess && deliveries.data.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {deliveries.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="w-24 font-medium">{PLATFORM_LABELS[d.platform]}</span>
              <Badge value={d.state} />
              <span className="text-xs text-slate-500">
                {d.attemptCount} attempt{d.attemptCount === 1 ? '' : 's'}
                {d.nextRetryAt && d.state === 'RETRY_WAITING'
                  ? ` · next ${formatDateTime(d.nextRetryAt)}`
                  : ''}
              </span>
              {d.lastError && d.state !== 'PUBLISHED' && (
                <span className="basis-full text-xs text-red-700">{d.lastError}</span>
              )}
              {(d.state === 'RETRY_WAITING' || d.state === 'FAILED') && (
                <button
                  type="button"
                  className={`${btnGhost} ms-auto py-1`}
                  disabled={fix.isPending}
                  onClick={() => fix.mutate({ id: d.id, kind: 'retry' })}
                >
                  Retry now
                </button>
              )}
              {d.state === 'RECONCILIATION_REQUIRED' && (
                <button
                  type="button"
                  className={`${btnGhost} ms-auto py-1`}
                  disabled={fix.isPending}
                  onClick={() => fix.mutate({ id: d.id, kind: 'reconcile' })}
                >
                  Check outcome
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
