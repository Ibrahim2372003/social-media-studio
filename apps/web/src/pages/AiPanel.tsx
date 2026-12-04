import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  api,
  type AiOperation,
  type AiSuggestion,
  type AlternativesResult,
  type ExplainResult,
  type HashtagsResult,
  type Platform,
  type Post,
  type ReviewResult,
  type TextResult,
} from '../api';
import { isEditable, PLATFORM_LABELS, PLATFORMS, wordDiff, type DirChoice } from '../lib';
import { btnGhost, btnPrimary, ErrorBox, inputCls, Spinner } from '../ui';

const OPS: { op: AiOperation; label: string }[] = [
  { op: 'CORRECT', label: 'Correct' },
  { op: 'IMPROVE', label: 'Improve' },
  { op: 'REVIEW', label: 'Review' },
  { op: 'EXPLAIN', label: 'Explain' },
  { op: 'ALTERNATIVES', label: 'Alternatives' },
  { op: 'ADAPT', label: 'Adapt' },
  { op: 'HASHTAGS', label: 'Hashtags' },
];

export function AiPanel({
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
  if (s.operation === 'HASHTAGS') {
    const r = s.result as HashtagsResult;
    return (
      <div className="mt-4 border-t border-slate-100 pt-3">
        {r.hashtags.length === 0 ? (
          <p className="text-sm text-slate-500">No hashtags suggested for this text.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {r.hashtags.map((tag) => (
              <li
                key={tag}
                className="rounded-full bg-indigo-50 px-2 py-0.5 text-sm font-medium text-indigo-700"
                dir="auto"
              >
                {tag}
              </li>
            ))}
          </ul>
        )}
        {r.notes.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-slate-500">
            {r.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        {r.hashtags.length > 0 && (
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            disabled={!canAccept || accepting}
            onClick={() => onAccept(`${s.original.trimEnd()}\n\n${r.hashtags.join(' ')}`)}
          >
            Add them to the post
          </button>
        )}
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
  // Compare what a reader sees: a difference only in leading or trailing
  // whitespace is not a suggestion, and Accept should not be offered for it.
  const unchanged = r.text.trim() === s.original.trim();
  // Silence after pressing an operation reads as a broken button, so say the
  // suggestion changes nothing instead of showing a card that cannot be accepted.
  if (unchanged) {
    return (
      <div className="mt-4 border-t border-slate-100 pt-3">
        <p className="rounded-lg bg-slate-50 p-2 text-sm text-slate-600" role="status">
          No changes needed: the suggestion is the same as the saved text, so there is nothing to
          accept.
        </p>
        {meta}
      </div>
    );
  }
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
