import { describe, expect, it } from 'vitest';
import { PLATFORM_LIMITS } from './lib';
import { TEMPLATES, templatePreview } from './templates';

describe('post templates', () => {
  it('have unique ids, a name, a description and real content', () => {
    const ids = TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of TEMPLATES) {
      expect(t.name.length).toBeGreaterThan(3);
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.content.trim().length).toBeGreaterThan(40);
      expect(t.platforms.length).toBeGreaterThan(0);
    }
  });

  it('fit every platform they target', () => {
    for (const t of TEMPLATES) {
      for (const platform of t.platforms) {
        expect(t.content.length).toBeLessThanOrEqual(PLATFORM_LIMITS[platform]);
      }
    }
  });

  it('include an Arabic template and leave obvious placeholders to fill in', () => {
    expect(TEMPLATES.some((t) => /[\u0600-\u06FF]/.test(t.content))).toBe(true);
    expect(TEMPLATES.filter((t) => t.content.includes('[')).length).toBeGreaterThan(3);
  });

  it('previews the first non-empty line, shortened', () => {
    expect(templatePreview(TEMPLATES[0]!)).toBe('It is live.');
    const long = { ...TEMPLATES[0]!, content: `${'x'.repeat(120)}\nrest` };
    expect(templatePreview(long)).toHaveLength(91);
  });
});
