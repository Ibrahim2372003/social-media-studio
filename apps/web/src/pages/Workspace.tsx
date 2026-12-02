import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  ApiError,
  type AiOperation,
  type AiSuggestion,
  type AlternativesResult,
  type ExplainResult,
  type Platform,
  type Post,
  type ReviewResult,
  type TextResult,
} from '../api';
import {
  charCount,
  formatDateTime,
  isEditable,
  limitStatuses,
  NEXT_STATUSES,
  newIdempotencyKey,
  PLATFORM_LABELS,
  PLATFORMS,
  textDirection,
  toLocalInput,
  wordDiff,
  type DirChoice,
} from '../lib';
import { Badge, btnGhost, btnPrimary, Empty, ErrorBox, inputCls, Spinner } from '../ui';

const OPS: { op: AiOperation; label: string }[] = [
  { op: 'CORRECT', label: 'Correct' },
  { op: 'IMPROVE', label: 'Improve' },
  { op: 'REVIEW', label: 'Review' },
  { op: 'EXPLAIN', label: 'Explain' },
  { op: 'ALTERNATIVES', label: 'Alternatives' },
  { op: 'ADAPT', label: 'Adapt' },
];

export function Workspace({ postId }: { postId: string }) {
  const post = useQuery({
    queryKey: ['post', postId],
    queryFn: () => api.getPost(postId),
    retry: false,
  });
  if (post.isPending) return <Spinner />;
  if (post.isError) {
    return (
      <div className="space-y-3">
        <ErrorBox error={post.error} onRetry={() => void post.refetch()} />
        <a href="#/posts" className={btnGhost}>
          Back to posts
        </a>
      </div>
    );
  }
  return <Editor key={postId} post={post.data} />;
}

function Editor({ post }: { post: Post }) {
  const qc = useQueryClient();
  const saved = post.currentVersion?.content ?? '';
  const baseVersionId = post.currentVersion?.id;
  const editable = isEditable(post.status);

  const [draft, setDraft] = useState(saved);
  const [dir, setDir] = useState<DirChoice>('auto');
  const [conflict, setConflict] = useState(false);
  const dirty = draft !== saved;

  // Pick up a new saved version (accepted suggestion, restore) unless the user is mid-edit.
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (saved !== lastSaved.current) {
      if (draft === lastSaved.current) setDraft(saved);
      lastSaved.current = saved;
    }
  }, [saved, draft]);

  function refresh(updated?: Post) {
    if (updated) qc.setQueryData(['post', post.id], updated);
    void qc.invalidateQueries({ queryKey: ['posts'] });
    void qc.invalidateQueries({ queryKey: ['versions', post.id] });
  }

  const save = useMutation({
    mutationFn: () => api.updatePost(post.id, { content: draft, baseVersionId }),
    onSuccess: (p) => {
      setConflict(false);
      refresh(p);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
    },
  });
  const platformsMut = useMutation({
    mutationFn: (targetPlatforms: Platform[]) => api.updatePost(post.id, { targetPlatforms }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.deletePost(post.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['posts'] });
      window.location.hash = '#/posts';
    },
  });

  const limits = limitStatuses(draft, post.targetPlatforms);
  const mixed = textDirection(draft) === 'mixed';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <a href="#/posts" className="text-sm text-indigo-700 hover:underline">
          ← Posts
        </a>
        <h1 className="me-auto text-xl font-semibold">Writing workspace</h1>
        <Badge value={post.status} />
        <button
          type="button"
          className={btnGhost}
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm('Delete this post and all its versions?')) remove.mutate();
          }}
        >
          Delete
        </button>
      </div>
      {remove.isError && <ErrorBox error={remove.error} />}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-4">
          <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200" aria-label="Editor">
            {!editable && (
              <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                This post is {post.status.toLowerCase()} and locked. Move it back to draft to edit.
              </p>
            )}
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <label htmlFor="content" className="me-auto font-medium">
                Text
              </label>
              <span className="text-slate-500">Direction</span>
              <div
                role="group"
                aria-label="Text direction"
                className="flex overflow-hidden rounded-lg border border-slate-300"
              >
                {(['auto', 'ltr', 'rtl'] as DirChoice[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={dir === d}
                    onClick={() => setDir(d)}
                    className={`px-2.5 py-1 text-xs font-medium ${dir === d ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
                  >
                    {d === 'auto' ? 'Auto' : d.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="content"
              dir={dir}
              rows={10}
              value={draft}
              disabled={!editable}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write your post. Arabic, English or both."
              className={`${inputCls} min-h-48 leading-7`}
            />
            {mixed && dir === 'auto' && (
              <p className="mt-1 text-xs text-slate-500">
                Mixed Arabic and English text: each line takes the direction of its first letter.
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={btnPrimary}
                disabled={!dirty || !editable || save.isPending}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Saving…' : 'Save version'}
              </button>
              <button
                type="button"
                className={btnGhost}
                disabled={!dirty}
                onClick={() => setDraft(saved)}
              >
                Discard changes
              </button>
              <span className="text-xs text-slate-500" role="status">
                {dirty ? 'Unsaved changes' : save.isSuccess ? 'Saved' : ''}
              </span>
              <span className="ms-auto text-xs tabular-nums text-slate-500">
                {charCount(draft)} chars
              </span>
            </div>
            {conflict && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
              >
                This post changed somewhere else since you opened it. Your text is still here.
                <button
                  type="button"
                  className="ms-2 font-medium underline"
                  onClick={() => {
                    setConflict(false);
                    void qc.invalidateQueries({ queryKey: ['post', post.id] });
                  }}
                >
                  Load the latest version
                </button>
              </div>
            )}
            {save.isError && !conflict && (
              <div className="mt-3">
                <ErrorBox error={save.error} />
              </div>
            )}
          </section>

          <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200" aria-label="Platforms">
            <h2 className="mb-2 font-medium">Target platforms</h2>
            <div className="flex flex-wrap gap-2">
              {PLATFORMS.map((p) => {
                const on = post.targetPlatforms.includes(p);
                return (
                  <label
                    key={p}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300'}`}
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!editable || platformsMut.isPending}
                      onChange={() =>
                        platformsMut.mutate(
                          on
                            ? post.targetPlatforms.filter((x) => x !== p)
                            : [...post.targetPlatforms, p],
                        )
                      }
                    />
                    {PLATFORM_LABELS[p]}
                  </label>
                );
              })}
            </div>
            {platformsMut.isError && (
              <div className="mt-2">
                <ErrorBox error={platformsMut.error} />
              </div>
            )}
            {limits.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {limits.map((l) => (
                  <li key={l.platform} className={l.over ? 'text-red-700' : 'text-slate-600'}>
                    {PLATFORM_LABELS[l.platform]}: {l.used} / {l.limit}
                    {l.over && ` (${l.used - l.limit} over)`}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Publishing post={post} dirty={dirty} onChange={refresh} />
        </div>

        <div className="space-y-4">
          <AiPanel post={post} dirty={dirty} dir={dir} onAccepted={refresh} />
          <Versions post={post} dir={dir} onRestored={refresh} />
        </div>
      </div>
    </div>
  );
}

function AiPanel({
  post,
  dirty,
  dir,
  onAccepted,
}: {
  post: Post;
  dirty: boolean;
  dir: DirChoice;
  onAccepted: (p: Post) => void;
}) {
  const [platform, setPlatform] = useState<Platform>(post.targetPlatforms[0] ?? 'X');
  const [last, setLast] = useState<{ op: AiOperation; platform?: Platform } | null>(null);
  const [suggestion, setSuggestion] = useState<AiSuggestion | null>(null);
  const editable = isEditable(post.status);
  const empty = (post.currentVersion?.content ?? '').trim() === '';

  const run = useMutation({
    mutationFn: (req: { op: AiOperation; platform?: Platform }) =>
      api.runAi(post.id, {
        operation: req.op,
        ...(req.platform ? { platform: req.platform } : {}),
        ...(req.op === 'ALTERNATIVES' ? { count: 3 } : {}),
      }),
    onSuccess: setSuggestion,
  });
  const accept = useMutation({
    mutationFn: (text: string) =>
      api.updatePost(post.id, {
        content: text,
        baseVersionId: suggestion!.baseVersionId,
        source: 'AI_ACCEPTED',
      }),
    onSuccess: (p) => {
      setSuggestion(null);
      onAccepted(p);
    },
  });

  function start(op: AiOperation) {
    const req = { op, ...(op === 'ADAPT' || op === 'REVIEW' ? { platform } : {}) };
    setLast(req);
    setSuggestion(null);
    accept.reset();
    run.mutate(req);
  }

  const blocked = dirty || empty;
  return (
    <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200" aria-label="AI review panel">
      <h2 className="font-medium">AI assistant</h2>
      <p className="mt-1 text-xs text-slate-500">
        Works on the saved version. Nothing changes until you accept a suggestion.
      </p>
      {blocked && (
        <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
          {empty
            ? 'Write and save some text first.'
            : 'Save your changes first so the assistant sees them.'}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-500" htmlFor="ai-platform">
          Platform for Review / Adapt
        </label>
        <select
          id="ai-platform"
          className={`${inputCls} w-auto py-1`}
          value={platform}
          onChange={(e) => setPlatform(e.target.value as Platform)}
        >
          {PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {PLATFORM_LABELS[p]}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {OPS.map(({ op, label }) => (
          <button
            key={op}
            type="button"
            className={btnGhost}
            disabled={blocked || run.isPending}
            onClick={() => start(op)}
          >
            {label}
          </button>
        ))}
      </div>

      {run.isPending && <Spinner label="Thinking…" />}
      {run.isError && (
        <div className="mt-3">
          <ErrorBox error={run.error} onRetry={last ? () => start(last.op) : undefined} />
        </div>
      )}
      {suggestion && (
        <Suggestion
          s={suggestion}
          dir={dir}
          canAccept={editable && suggestion.editable}
          accepting={accept.isPending}
          onAccept={(t) => accept.mutate(t)}
          onReject={() => setSuggestion(null)}
          onRetry={() => last && start(last.op)}
        />
      )}
      {accept.isError && (
        <div className="mt-3">
          <ErrorBox error={accept.error} />
        </div>
      )}
    </section>
  );
}

function Suggestion({
  s,
  dir,
  canAccept,
  accepting,
  onAccept,
  onReject,
  onRetry,
}: {
  s: AiSuggestion;
  dir: DirChoice;
  canAccept: boolean;
  accepting: boolean;
  onAccept: (text: string) => void;
  onReject: () => void;
  onRetry: () => void;
}) {
  const controls = (text?: string) => (
    <div className="mt-3 flex flex-wrap gap-2">
      {text !== undefined && (
        <button
          type="button"
          className={btnPrimary}
          disabled={!canAccept || accepting}
          onClick={() => onAccept(text)}
        >
          {accepting ? 'Applying…' : 'Accept'}
        </button>
      )}
      <button type="button" className={btnGhost} onClick={onReject}>
        Reject
      </button>
      <button type="button" className={btnGhost} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
  const meta = (
    <p className="text-xs text-slate-400">
      {s.provider} · {s.promptVersion}
    </p>
  );

  if (s.operation === 'REVIEW') {
    const r = s.result as ReviewResult;
    return (
      <div className="mt-4 border-t border-slate-100 pt-3">
        <p className="font-medium">
          {r.verdict === 'ready' ? 'Ready to publish' : 'Needs changes'} · {r.score}/100
        </p>
        {r.issues.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">No issues found.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {r.issues.map((i) => (
              <li
                key={i.code + i.message}
                className={
                  i.severity === 'error'
                    ? 'text-red-700'
                    : i.severity === 'warning'
                      ? 'text-amber-700'
                      : 'text-slate-600'
                }
              >
                {i.message}
              </li>
            ))}
          </ul>
        )}
        {meta}
        {controls()}
      </div>
    );
  }
  if (s.operation === 'EXPLAIN') {
    const r = s.result as ExplainResult;
    return (
      <div className="mt-4 border-t border-slate-100 pt-3 text-sm">
        <p dir="auto">{r.summary}</p>
        <p className="mt-2 text-slate-600">
          {r.wordCount} words · {r.sentenceCount} sentences · tone {r.tone}
        </p>
        {r.hashtags.length > 0 && (
          <p className="text-slate-600">Hashtags: {r.hashtags.join(' ')}</p>
        )}
        {r.mentions.length > 0 && (
          <p className="text-slate-600">Mentions: {r.mentions.join(' ')}</p>
        )}
        {r.urls.length > 0 && <p className="break-all text-slate-600">Links: {r.urls.join(' ')}</p>}
        {meta}
        {controls()}
      </div>
    );
  }
  if (s.operation === 'ALTERNATIVES') {
    const r = s.result as AlternativesResult;
    return (
      <div className="mt-4 border-t border-slate-100 pt-3">
        <ul className="space-y-3">
          {r.alternatives.map((a) => (
            <li key={a.label} className="rounded-lg bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-500">{a.label}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm" dir={dir}>
                {a.text}
              </p>
              <button
                type="button"
                className={`${btnGhost} mt-2`}
                disabled={!canAccept || accepting}
                onClick={() => onAccept(a.text)}
              >
                Use this one
              </button>
            </li>
          ))}
        </ul>
        {meta}
        {controls()}
      </div>
    );
  }
  const r = s.result as TextResult;
  const unchanged = r.text === s.original;
  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <div className="grid gap-3">
        <div>
          <p className="text-xs font-medium text-slate-500">Original</p>
          <p className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-sm" dir={dir}>
            {s.original}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-500">
            Suggested{s.platform ? ` for ${s.platform}` : ''}
          </p>
          <p className="mt-1 whitespace-pre-wrap rounded-lg bg-indigo-50 p-2 text-sm" dir={dir}>
            {unchanged
              ? r.text
              : wordDiff(s.original, r.text).map((part, i) =>
                  part.kind === 'same' ? (
                    <span key={i}>{part.text}</span>
                  ) : part.kind === 'add' ? (
                    <ins key={i} className="rounded bg-emerald-200/70 no-underline">
                      {part.text}
                    </ins>
                  ) : (
                    <del key={i} className="rounded bg-red-200/70 text-red-800">
                      {part.text}
                    </del>
                  ),
                )}
          </p>
        </div>
      </div>
      {unchanged && <p className="mt-2 text-sm text-slate-500">No changes suggested.</p>}
      {r.notes.length > 0 && (
        <ul className="mt-2 list-disc ps-5 text-xs text-slate-600">
          {r.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {meta}
      {controls(unchanged ? undefined : r.text)}
    </div>
  );
}

function Versions({
  post,
  dir,
  onRestored,
}: {
  post: Post;
  dir: DirChoice;
  onRestored: (p: Post) => void;
}) {
  const versions = useQuery({
    queryKey: ['versions', post.id],
    queryFn: () => api.listVersions(post.id),
  });
  const restore = useMutation({
    mutationFn: (versionId: string) => api.restoreVersion(post.id, versionId),
    onSuccess: onRestored,
  });
  const editable = isEditable(post.status);
  const sourceLabel = { USER: 'You', AI_ACCEPTED: 'AI suggestion', RESTORED: 'Restored' } as const;
  return (
    <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200" aria-label="Version history">
      <h2 className="mb-2 font-medium">Version history</h2>
      {versions.isPending && <Spinner />}
      {versions.isError && (
        <ErrorBox error={versions.error} onRetry={() => void versions.refetch()} />
      )}
      {versions.isSuccess && versions.data.length === 0 && <Empty title="No versions yet" />}
      {restore.isError && <ErrorBox error={restore.error} />}
      {versions.isSuccess && (
        <ol className="space-y-3">
          {[...versions.data]
            .sort((a, b) => b.number - a.number)
            .map((v) => {
              const current = v.id === post.currentVersion?.id;
              return (
                <li key={v.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">v{v.number}</span>
                    <span>{sourceLabel[v.source]}</span>
                    <span>{formatDateTime(v.createdAt)}</span>
                    {current && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
                        current
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm" dir={dir}>
                    {v.content || '(empty)'}
                  </p>
                  {!current && (
                    <button
                      type="button"
                      className={`${btnGhost} mt-2`}
                      disabled={!editable || restore.isPending}
                      onClick={() => restore.mutate(v.id)}
                    >
                      Restore this version
                    </button>
                  )}
                </li>
              );
            })}
        </ol>
      )}
    </section>
  );
}

function Publishing({
  post,
  dirty,
  onChange,
}: {
  post: Post;
  dirty: boolean;
  onChange: (p?: Post) => void;
}) {
  const qc = useQueryClient();
  const [when, setWhen] = useState(toLocalInput(post.scheduledAt));
  const keyRef = useRef<{ versionId: string; key: string } | null>(null);
  const versionId = post.currentVersion?.id ?? '';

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
    mutationFn: (body: { status: Post['status']; scheduledAt?: string }) =>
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
  const canPublish = (post.status === 'READY' || post.status === 'SCHEDULED') && !dirty;
  const label: Record<Post['status'], string> = {
    DRAFT: 'Back to draft',
    READY: 'Mark ready',
    SCHEDULED: 'Schedule',
    ARCHIVED: 'Archive',
  };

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
          Scheduled for {formatDateTime(post.scheduledAt)}
        </p>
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
              onClick={() => status.mutate({ status: s })}
            >
              {label[s]}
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
