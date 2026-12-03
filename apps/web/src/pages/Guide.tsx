import { GUIDE_SECTIONS } from '../guide';
import { requestTourStart } from '../tour';
import { btnPrimary } from '../ui';

/** Persistent how-to page: a short tutorial per feature (Phase 11). */
export function Guide() {
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3">
        <div className="me-auto">
          <h1 className="text-xl font-semibold">Guide</h1>
          <p className="mt-1 text-sm text-slate-500">
            A short tutorial for every feature. The same text ships in the repository as
            docs/user-guide.md.
          </p>
        </div>
        <button type="button" className={btnPrimary} onClick={requestTourStart}>
          Restart the tour
        </button>
      </div>
      {GUIDE_SECTIONS.map((section) => (
        <section
          key={section.id}
          aria-labelledby={`guide-${section.id}`}
          className="rounded-xl bg-white p-5 ring-1 ring-slate-200"
        >
          <h2 id={`guide-${section.id}`} className="font-semibold">
            {section.title}
          </h2>
          <p className="mt-1 text-sm text-slate-500">{section.intro}</p>
          <ol className="mt-3 list-decimal space-y-1.5 ps-5 text-sm text-slate-700">
            {section.steps.map((text, i) => (
              <li key={i} dir="auto">
                {text}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
