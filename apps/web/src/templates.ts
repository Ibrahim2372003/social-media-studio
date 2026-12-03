/**
 * Ready-made post templates (Phase 13). Pure data so the Templates page and
 * its tests stay simple; using one creates a draft with the text already in.
 */

import type { Platform } from './api';

export interface PostTemplate {
  id: string;
  name: string;
  description: string;
  /** Placeholder text that becomes the new draft's content. */
  content: string;
  platforms: Platform[];
}

export const TEMPLATES: PostTemplate[] = [
  {
    id: 'launch',
    name: 'Project launch',
    description:
      'Announce that something you built is live, with a short hook and a call to action.',
    content:
      'It is live.\n\n[Project name] is now available - [one line on what it does and who it helps].\n\nBuilt with [stack]. Free to try: [link]\n\n#buildinpublic',
    platforms: ['X', 'LINKEDIN'],
  },
  {
    id: 'launch-ar',
    name: 'إعلان إطلاق',
    description: 'نفس فكرة إعلان الإطلاق، بالعربي.',
    content:
      'أخيرًا نزل.\n\n[اسم المشروع] متاح الآن - [سطر واحد عن اللي بيعمله ولمين].\n\nاتبنى بـ [التقنيات]. التجربة مجانية: [الرابط]',
    platforms: ['X', 'LINKEDIN'],
  },
  {
    id: 'tech-tip',
    name: 'Technical tip',
    description: 'Share one thing you learned, why it matters and where to read more.',
    content:
      'TIL: [the tip in one sentence].\n\nWhy it matters: [the problem it prevents].\n\nI hit this while building [project]; details in the repo: [link]',
    platforms: ['X', 'LINKEDIN'],
  },
  {
    id: 'weekly-recap',
    name: 'Weekly recap',
    description: 'Summarize what shipped this week in three short bullets.',
    content:
      'This week in [project]:\n\n- [shipped thing 1]\n- [shipped thing 2]\n- [what is next]\n\nFull notes: [link]',
    platforms: ['LINKEDIN', 'X'],
  },
  {
    id: 'behind-the-scenes',
    name: 'Behind the scenes',
    description: 'A quick look at how something was built - good for building an audience.',
    content:
      'Behind the scenes of [feature]:\n\n[the interesting constraint]\n[the approach you took]\n[what you would do differently]\n\nCode: [link]',
    platforms: ['LINKEDIN'],
  },
  {
    id: 'thank-you',
    name: 'Thank you',
    description: 'Thank the people who tried, reported bugs or supported the project.',
    content:
      'Thank you to everyone who tried [project] in its first [week/month].\n\n[what their feedback changed]\n\nIf you have not tried it yet: [link]',
    platforms: ['X', 'LINKEDIN', 'TELEGRAM'],
  },
  {
    id: 'hiring',
    name: 'Hiring / collaboration',
    description: 'Ask for collaborators or contributors with a clear, specific call.',
    content:
      'Looking for [role/skill] to help with [project].\n\nWhat it involves: [scope]\nWhat you get: [credit/learning/paid]\n\nReply here or DM me.',
    platforms: ['LINKEDIN', 'X'],
  },
];

/** Rough preview line for a template card. */
export function templatePreview(template: PostTemplate): string {
  const firstLine = template.content.split('\n').find((line) => line.trim().length > 0) ?? '';
  return firstLine.length > 90 ? `${firstLine.slice(0, 90)}…` : firstLine;
}
