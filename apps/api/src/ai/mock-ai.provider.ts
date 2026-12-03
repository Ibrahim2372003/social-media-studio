import { Injectable } from '@nestjs/common';
import { PLATFORM_CHAR_LIMITS } from '../posts/post-rules.js';
import {
  DEFAULT_ALTERNATIVES,
  MAX_ALTERNATIVES,
  type AIWritingProvider,
  type AiRequest,
  type AlternativesResult,
  type ExplainResult,
  type HashtagsResult,
  type ReviewIssue,
  type ReviewResult,
  type TextResult,
} from './ai.types.js';

const TYPOS: Record<string, string> = {
  teh: 'the',
  recieve: 'receive',
  definately: 'definitely',
  adress: 'address',
  wich: 'which',
  becuase: 'because',
  seperate: 'separate',
  occured: 'occurred',
  dont: "don't",
  cant: "can't",
  doesnt: "doesn't",
  im: "I'm",
};
const FILLERS = /\b(very|really|just|actually|basically)\s+/gi;
const HASHTAG = /(?:^|\s)(#[\p{L}\p{N}_]+)/gu;
const MENTION = /(?:^|\s)(@[A-Za-z0-9_]+)/g;
const URL_RE = /https?:\/\/\S+/g;

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?؟])\s+|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function extractHashtags(text: string): string[] {
  return [...text.matchAll(HASHTAG)].map((m) => m[1]!);
}

/** Cut at a word boundary so the result is at most `limit` characters. */
export function truncateAtWord(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = Math.max(limit - 1, 0);
  const cut = text.slice(0, room);
  const space = cut.lastIndexOf(' ');
  const base = space > room * 0.5 ? cut.slice(0, space) : cut;
  return `${base.trimEnd()}…`;
}

/** Spelling, spacing and punctuation only. Wording and meaning stay as written. */
export function correctText(input: string): TextResult {
  const notes: string[] = [];
  let text = input.replace(/\r\n?/g, '\n');
  const step = (next: string, note: string) => {
    if (next !== text) notes.push(note);
    text = next;
  };

  // URLs are protected from every rule below.
  const urls: string[] = [];
  text = text.replace(URL_RE, (u) => `\uE000${urls.push(u) - 1}\uE000`);

  step(text.replace(/\u0640/g, ''), 'Removed Arabic tatweel.');
  step(text.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/gm, ''), 'Collapsed extra spaces.');
  step(text.replace(/\s+([,;!?،؛؟])/g, '$1'), 'Removed spaces before punctuation.');
  step(text.replace(/([,;!?،؛؟])(?=[\p{L}])/gu, '$1 '), 'Added a space after punctuation.');
  step(text.replace(/([!?؟])\1+/g, '$1'), 'Reduced repeated punctuation.');
  step(
    text.replace(/\b[A-Za-z]+\b/g, (w) => {
      const fixed = TYPOS[w.toLowerCase()];
      return fixed ? fixed : w;
    }),
    'Fixed common spelling mistakes.',
  );
  step(text.replace(/\bi\b/g, 'I'), 'Capitalized "I".');
  step(
    text.replace(
      /(^|[.!?]\s+|\n)([a-z])/g,
      (_m, lead: string, c: string) => lead + c.toUpperCase(),
    ),
    'Capitalized the start of sentences.',
  );
  text = text.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => urls[Number(i)]!);
  text = text.trim();
  // Whitespace at the edges changes nothing a reader can see, so it is not worth
  // offering as a suggestion: say the text already reads fine.
  if (text === input.trim()) return { text: input, notes: ['No changes needed.'] };
  return { text, notes };
}

function improveText(input: string): TextResult {
  const corrected = correctText(input);
  const notes = [...corrected.notes];
  const trimmed = corrected.text.replace(FILLERS, '');
  if (trimmed !== corrected.text) notes.push('Removed filler words.');
  return {
    text: trimmed,
    notes: notes.length > 0 ? notes : ['No changes needed.'],
  };
}

function review(request: AiRequest): ReviewResult {
  const { text } = request;
  const issues: ReviewIssue[] = [];
  const add = (code: string, severity: ReviewIssue['severity'], message: string) =>
    issues.push({ code, severity, message });

  if (text.trim().length === 0) add('EMPTY', 'error', 'The post is empty.');
  if (request.platform && request.platformLimit) {
    const limit = request.platformLimit;
    if (text.length > limit) {
      add(
        'TOO_LONG',
        'error',
        `${text.length} characters, over the ${limit} limit for ${request.platform}.`,
      );
    } else if (text.length > limit * 0.9) {
      add(
        'NEAR_LIMIT',
        'warning',
        `Close to the ${limit} character limit for ${request.platform}.`,
      );
    }
  }
  const latin = text.match(/[A-Za-z]/g) ?? [];
  const upper = text.match(/[A-Z]/g) ?? [];
  if (latin.length >= 10 && upper.length / latin.length > 0.6) {
    add('SHOUTING', 'warning', 'Most of the text is in capital letters.');
  }
  const tags = extractHashtags(text);
  const tagLimit = request.platform === 'X' ? 2 : 5;
  if (tags.length > tagLimit) {
    add('MANY_HASHTAGS', 'warning', `${tags.length} hashtags. Keep it to ${tagLimit} or fewer.`);
  }
  if (/([!?؟])\1/.test(text)) add('EXCESS_PUNCTUATION', 'warning', 'Repeated ! or ? marks.');
  if (correctText(text).text !== text.trim()) {
    add('TYPOS', 'info', 'Spelling or spacing can be fixed. Try the correction.');
  }
  if (request.language === 'mixed') {
    add('MIXED_DIRECTION', 'info', 'Arabic and English are mixed. Check how it reads on a phone.');
  }
  if (words(text).length > 0 && !/[?؟]|https?:\/\/|#/.test(text)) {
    add('NO_HOOK', 'info', 'No question, link or hashtag to invite a reaction.');
  }

  const penalty = { error: 40, warning: 15, info: 5 } as const;
  const score = Math.max(0, 100 - issues.reduce((sum, i) => sum + penalty[i.severity], 0));
  const verdict = issues.some((i) => i.severity === 'error') ? 'needs_changes' : 'ready';
  return { verdict, score, issues };
}

function explain(request: AiRequest): ExplainResult {
  const { text } = request;
  const list = sentences(text);
  const wordCount = words(text).length;
  const tone: ExplainResult['tone'] = /[!]/.test(text)
    ? 'excited'
    : /[?؟]/.test(text)
      ? 'questioning'
      : 'neutral';
  const first = list[0] ?? '';
  const language = request.language;
  const summary =
    wordCount === 0
      ? 'The post is empty.'
      : `A ${tone} ${language === 'unknown' ? '' : `${language} `}post of ${wordCount} words in ${list.length} sentence${list.length === 1 ? '' : 's'}. It opens with: "${truncateAtWord(first, 80)}"`.replace(
          /\s+/g,
          ' ',
        );
  return {
    summary,
    tone,
    language,
    wordCount,
    sentenceCount: list.length,
    hashtags: extractHashtags(text),
    mentions: [...text.matchAll(MENTION)].map((m) => m[1]!),
    urls: text.match(URL_RE) ?? [],
  };
}

function alternatives(request: AiRequest): AlternativesResult {
  const base = improveText(request.text).text;
  const list = sentences(base);
  const tags = extractHashtags(base);
  const withoutTags = base
    .replace(HASHTAG, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const candidates: { label: string; text: string }[] = [
    { label: 'Polished', text: base },
    { label: 'Concise', text: list.slice(0, Math.max(1, Math.ceil(list.length / 2))).join(' ') },
    { label: 'Line breaks', text: list.join('\n') },
    {
      label: 'Hashtags at the end',
      text: tags.length > 0 ? `${withoutTags}\n\n${tags.join(' ')}` : base,
    },
    { label: 'No hashtags', text: withoutTags },
  ];
  const wanted = Math.min(request.count ?? DEFAULT_ALTERNATIVES, MAX_ALTERNATIVES);
  const seen = new Set<string>();
  const out: { label: string; text: string }[] = [];
  for (const c of candidates) {
    if (c.text.length === 0 || seen.has(c.text)) continue;
    seen.add(c.text);
    out.push(c);
    if (out.length === wanted) break;
  }
  return { alternatives: out };
}

function adapt(request: AiRequest): TextResult {
  const platform = request.platform!;
  const limit = request.platformLimit ?? PLATFORM_CHAR_LIMITS[platform];
  const base = improveText(request.text);
  const notes = base.notes.filter((n) => n !== 'No changes needed.');
  let text = base.text;
  const tags = extractHashtags(text);

  if (platform === 'X') {
    if (tags.length > 2) {
      const keep = new Set(tags.slice(0, 2));
      text = text
        .replace(HASHTAG, (m, tag: string) => (keep.has(tag) ? m : ''))
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      notes.push('Kept the first 2 hashtags for X.');
    }
  } else if (platform === 'LINKEDIN') {
    const list = sentences(text);
    if (list.length > 2) {
      text = list.join('\n\n');
      notes.push('Split into short paragraphs for LinkedIn.');
    }
  } else if (platform === 'INSTAGRAM' && tags.length > 0) {
    const body = text
      .replace(HASHTAG, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    text = `${body}\n\n${tags.join(' ')}`;
    notes.push('Moved hashtags to the end for Instagram.');
  }
  if (text.length > limit) {
    text = truncateAtWord(text, limit);
    notes.push(`Shortened to fit ${limit} characters. Check that nothing important was cut.`);
  }
  return { text, notes: notes.length > 0 ? notes : [`Already fits ${platform}.`] };
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'from',
  'your',
  'you',
  'are',
  'was',
  'have',
  'has',
  'not',
  'but',
  'our',
  'out',
  'its',
  'into',
  'they',
  'them',
  'will',
  'just',
  'about',
  'after',
  'before',
  'when',
  'what',
  'who',
  'how',
  'why',
  'all',
  'any',
  'can',
  'may',
  'new',
  'now',
  'one',
  'two',
  'via',
  'per',
  'من',
  'في',
  'على',
  'عن',
  'إلى',
  'الى',
  'هذا',
  'هذه',
  'اللي',
  'التي',
  'الذي',
  'مع',
  'كل',
  'بعد',
  'قبل',
  'عشان',
  'على',
  'او',
  'أو',
]);

/** Latin and Arabic words of three letters or more, minus stopwords. */
function keywords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.match(/[\p{L}\p{N}_]+/gu) ?? []) {
    const word = raw.toLowerCase();
    if (word.length < 3 || STOPWORDS.has(word) || seen.has(word)) continue;
    if (/^https?$/.test(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

/** Rule-based hashtag suggestion: keeps the post's own tags, adds keywords. */
export function suggestHashtags(input: string): HashtagsResult {
  const existing = extractHashtags(input);
  const notes: string[] = [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const tag of existing) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  if (existing.length > 0) notes.push(`Kept ${existing.length} hashtag(s) already in the post.`);
  for (const word of keywords(input)) {
    if (tags.length >= 10) break;
    const tag = `#${word}`;
    if (!seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      tags.push(tag);
    }
  }
  if (tags.length === 0) notes.push('The post has no words to build hashtags from.');
  return { hashtags: tags.slice(0, 10), notes };
}

/**
 * Deterministic provider with no network access. It is the default, used by
 * tests and local development, and it is honest about being rule-based: it
 * fixes mechanics and reshapes text, it does not understand the post.
 */
@Injectable()
export class MockAIProvider implements AIWritingProvider {
  readonly name = 'mock';

  async run(request: AiRequest): Promise<unknown> {
    switch (request.operation) {
      case 'CORRECT':
        return correctText(request.text);
      case 'IMPROVE':
        return improveText(request.text);
      case 'REVIEW':
        return review(request);
      case 'EXPLAIN':
        return explain(request);
      case 'ALTERNATIVES':
        return alternatives(request);
      case 'ADAPT':
        return adapt(request);
      case 'HASHTAGS':
        return suggestHashtags(request.text);
    }
  }
}
