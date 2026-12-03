import { useCallback, useEffect, useState } from 'react';
import { markTourSeen, resetTour, TOUR_STEPS, tourSeen } from './guide';
import { btnGhost, btnPrimary } from './ui';

/** Window event that (re)starts the onboarding tour, e.g. from the Guide page. */
export const START_TOUR_EVENT = 'studio:start-tour';

export function requestTourStart(): void {
  window.dispatchEvent(new Event(START_TOUR_EVENT));
}

/**
 * First-visit guided tour: a small card that walks through the app's screens.
 * Skippable, remembered in localStorage, restartable via requestTourStart().
 */
export function OnboardingTour() {
  const [stepIndex, setStepIndex] = useState<number | null>(null);

  const start = useCallback(() => {
    resetTour();
    setStepIndex(0);
  }, []);

  useEffect(() => {
    if (!tourSeen()) setStepIndex(0);
    window.addEventListener(START_TOUR_EVENT, start);
    return () => window.removeEventListener(START_TOUR_EVENT, start);
  }, [start]);

  useEffect(() => {
    if (stepIndex === null) return;
    const route = TOUR_STEPS[stepIndex]!.route;
    if (route && window.location.hash !== route) window.location.hash = route;
  }, [stepIndex]);

  if (stepIndex === null) return null;
  const step = TOUR_STEPS[stepIndex]!;
  const last = stepIndex === TOUR_STEPS.length - 1;

  const finish = () => {
    markTourSeen();
    setStepIndex(null);
  };

  return (
    <div
      role="dialog"
      aria-label="Getting started tour"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg rounded-xl bg-white p-4 shadow-xl ring-1 ring-slate-300"
      onKeyDown={(e) => {
        if (e.key === 'Escape') finish();
      }}
    >
      <p className="text-xs font-medium uppercase tracking-wide text-indigo-600">
        Step {stepIndex + 1} of {TOUR_STEPS.length}
      </p>
      <h2 className="mt-1 font-semibold">{step.title}</h2>
      <p className="mt-1 text-sm text-slate-600">{step.body}</p>
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          // A dialog should grab focus; autoFocus is intentional here.
          autoFocus
          onClick={() => (last ? finish() : setStepIndex(stepIndex + 1))}
        >
          {last ? 'Done' : 'Next'}
        </button>
        {stepIndex > 0 && (
          <button type="button" className={btnGhost} onClick={() => setStepIndex(stepIndex - 1)}>
            Back
          </button>
        )}
        <button type="button" className={`${btnGhost} ms-auto`} onClick={finish}>
          Skip tour
        </button>
      </div>
    </div>
  );
}
