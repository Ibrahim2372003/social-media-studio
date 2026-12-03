import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { PLATFORM_LABELS } from '../lib';
import { templatePreview, TEMPLATES, type PostTemplate } from '../templates';
import { btnPrimary, ErrorBox } from '../ui';

/** Ready-made starting points: pick one and it opens as a new draft. */
export function Templates() {
  const qc = useQueryClient();

  const use = useMutation({
    mutationFn: (template: PostTemplate) =>
      api.createPost({ content: template.content, targetPlatforms: template.platforms }),
    onSuccess: (post) => {
      void qc.invalidateQueries({ queryKey: ['posts'] });
      window.location.hash = `#/posts/${post.id}`;
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Templates</h1>
        <p className="mt-1 text-sm text-slate-500">
          Pick a starting point; it opens as a new draft with the text and platforms filled in.
          Replace the bracketed parts and make it yours.
        </p>
      </div>

      {use.isError && <ErrorBox error={use.error} />}

      <ul className="grid gap-4 sm:grid-cols-2">
        {TEMPLATES.map((template) => (
          <li
            key={template.id}
            className="flex flex-col rounded-xl bg-white p-5 ring-1 ring-slate-200"
          >
            <h2 className="font-semibold" dir="auto">
              {template.name}
            </h2>
            <p className="mt-1 text-sm text-slate-500" dir="auto">
              {template.description}
            </p>
            <p
              className="mt-3 flex-1 whitespace-pre-line rounded-lg bg-slate-50 p-3 text-xs text-slate-600"
              dir="auto"
            >
              {templatePreview(template)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {template.platforms.map((p) => (
                <span
                  key={p}
                  className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
                >
                  {PLATFORM_LABELS[p]}
                </span>
              ))}
              <button
                type="button"
                className={`${btnPrimary} ms-auto`}
                disabled={use.isPending}
                onClick={() => use.mutate(template)}
              >
                {use.isPending && use.variables?.id === template.id ? 'Creating…' : 'Use template'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
