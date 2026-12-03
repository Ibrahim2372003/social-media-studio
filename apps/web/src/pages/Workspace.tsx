import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Platform, type Post } from '../api';
import {
  charCount,
  formatDateTime,
  isEditable,
  limitStatuses,
  PLATFORM_LABELS,
  PLATFORMS,
  textDirection,
  type DirChoice,
} from '../lib';
import { MediaPanel } from './MediaPanel';
import { Badge, btnGhost, btnPrimary, Empty, ErrorBox, inputCls, Spinner } from '../ui';

import { AiPanel } from './AiPanel';
import { Publishing } from './Publishing';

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
                This post is {post.status.replace(/_/g, ' ').toLowerCase()} and locked. Move it back
                to draft to edit.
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

          <MediaPanel post={post} onChange={refresh} />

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
