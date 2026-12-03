import { describe, expect, it } from 'vitest';
import { GUIDE_SECTIONS, markTourSeen, resetTour, TOUR_STEPS, tourSeen } from './guide';

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}

const brokenStorage = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};

describe('tour persistence', () => {
  it('is unseen by default, seen after markTourSeen, unseen again after resetTour', () => {
    const storage = memoryStorage();
    expect(tourSeen(storage)).toBe(false);
    markTourSeen(storage);
    expect(tourSeen(storage)).toBe(true);
    resetTour(storage);
    expect(tourSeen(storage)).toBe(false);
  });

  it('treats unavailable storage as seen so the tour never nags on every load', () => {
    expect(tourSeen(brokenStorage)).toBe(true);
    expect(() => markTourSeen(brokenStorage)).not.toThrow();
    expect(() => resetTour(brokenStorage)).not.toThrow();
  });
});

describe('tour steps', () => {
  it('has unique titles and substantial bodies', () => {
    const titles = TOUR_STEPS.map((s) => s.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const step of TOUR_STEPS) expect(step.body.length).toBeGreaterThan(40);
  });

  it('routes are hash routes or empty (stay on the current screen)', () => {
    for (const step of TOUR_STEPS) {
      expect(step.route === '' || step.route.startsWith('#/')).toBe(true);
    }
  });

  it('ends on the guide page', () => {
    expect(TOUR_STEPS[TOUR_STEPS.length - 1]!.route).toBe('#/guide');
  });
});

describe('guide sections', () => {
  it('covers the main features with an intro and at least three steps each', () => {
    expect(GUIDE_SECTIONS.length).toBeGreaterThanOrEqual(5);
    for (const section of GUIDE_SECTIONS) {
      expect(section.intro.length).toBeGreaterThan(10);
      expect(section.steps.length).toBeGreaterThanOrEqual(3);
      for (const step of section.steps) expect(step.length).toBeGreaterThan(10);
    }
  });

  it('section ids are unique and url-safe', () => {
    const ids = GUIDE_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
  });
});
