import { ConfigService } from '@nestjs/config';
import { BadGatewayException, GatewayTimeoutException, NotFoundException } from '@nestjs/common';
import { AiInvalidResponseError, validateAiResult } from './ai-response.js';
import { AiService } from './ai.service.js';
import { AI_PROMPT_VERSION, AI_OPERATIONS, type AiRequest } from './ai.types.js';
import { detectLanguage } from './language.js';
import { MockAIProvider, correctText, truncateAtWord } from './mock-ai.provider.js';
import { buildPrompt } from './prompts.js';
import type { PrismaService } from '../prisma/prisma.service.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const provider = new MockAIProvider();
const req = (over: Partial<AiRequest>): AiRequest => ({
  operation: 'CORRECT',
  text: '',
  language: 'en',
  promptVersion: AI_PROMPT_VERSION,
  ...over,
});
const run = (over: Partial<AiRequest>) => provider.run(req(over)) as Promise<Any>;

describe('language detection', () => {
  it('detects Arabic, English, mixed and neither', () => {
    expect(detectLanguage('مرحبا بكم في المتجر')).toBe('ar');
    expect(detectLanguage('Hello there')).toBe('en');
    expect(detectLanguage('مرحبا بكم في Social Media Studio الجديد')).toBe('mixed');
    expect(detectLanguage('12345 !!!')).toBe('unknown');
  });
  it('does not call a post mixed for one brand name', () => {
    expect(
      detectLanguage('أطلقنا اليوم منتجنا الجديد بالكامل مع شركائنا في الشرق الأوسط API'),
    ).toBe('ar');
  });
});

describe('MockAIProvider', () => {
  it('corrects English spacing, typos and capitals', async () => {
    const out = await run({ text: 'i dont like teh   new design ,really!!' });
    expect(out.text).toBe("I don't like the new design, really!");
    expect(out.notes.length).toBeGreaterThan(0);
  });

  it('corrects Arabic punctuation without touching the words', async () => {
    const out = await run({ text: 'مرحبا  بكم ، كيف حالكم ؟؟' });
    expect(out.text).toBe('مرحبا بكم، كيف حالكم؟');
  });

  it('removes Arabic tatweel only', async () => {
    expect((await run({ text: 'جمـــيل جدا' })).text).toBe('جميل جدا');
  });

  it('keeps URLs, hashtags and mentions intact', async () => {
    const text = 'check https://example.com/a,b?x=1 #launch @studio';
    const out = await run({ text });
    expect(out.text).toBe('Check https://example.com/a,b?x=1 #launch @studio');
  });

  it('is deterministic and idempotent on corrected text', async () => {
    const once = (await run({ text: 'teh post  is here .' })).text;
    expect(correctText(once).text).toBe(once);
    expect((await run({ text: 'teh post  is here .' })).text).toBe(once);
  });

  it('improve drops filler words', async () => {
    const out = await run({
      operation: 'IMPROVE',
      text: 'We are really excited. It is very good.',
    });
    expect(out.text).toBe('We are excited. It is good.');
  });

  it('review flags a post that is too long for its platform', async () => {
    const out = await run({
      operation: 'REVIEW',
      text: 'a'.repeat(300),
      platform: 'X',
      platformLimit: 280,
    });
    expect(out.verdict).toBe('needs_changes');
    expect(out.issues.map((i: { code: string }) => i.code)).toContain('TOO_LONG');
  });

  it('review passes a clean post and flags shouting and hashtags', async () => {
    const clean = await run({
      operation: 'REVIEW',
      text: 'Did you see our new release? https://x.dev',
    });
    expect(clean.verdict).toBe('ready');
    const noisy = await run({
      operation: 'REVIEW',
      text: 'BUY NOW BUY NOW!! #a #b #c #d #e #f',
    });
    expect(noisy.issues.map((i: { code: string }) => i.code)).toEqual(
      expect.arrayContaining(['SHOUTING', 'MANY_HASHTAGS', 'EXCESS_PUNCTUATION']),
    );
  });

  it('review notes mixed Arabic and English', async () => {
    const out = await run({
      operation: 'REVIEW',
      text: 'مرحبا بكم في Social Media Studio الجديد',
      language: 'mixed',
    });
    expect(out.issues.map((i: { code: string }) => i.code)).toContain('MIXED_DIRECTION');
  });

  it('explains counts, tone and entities', async () => {
    const out = await run({
      operation: 'EXPLAIN',
      text: 'Big news! Read https://a.dev with @team #launch',
    });
    expect(out).toMatchObject({
      tone: 'excited',
      wordCount: 7,
      hashtags: ['#launch'],
      mentions: ['@team'],
      urls: ['https://a.dev'],
    });
  });

  it('gives distinct alternatives up to the requested count', async () => {
    const text = 'First point. Second point. Third point. Fourth point. #one #two';
    const out = await run({ operation: 'ALTERNATIVES', text, count: 4 });
    const texts = out.alternatives.map((a: { text: string }) => a.text);
    expect(texts).toHaveLength(4);
    expect(new Set(texts).size).toBe(4);
    const one = await run({ operation: 'ALTERNATIVES', text: 'Short.', count: 5 });
    expect(one.alternatives.length).toBeGreaterThanOrEqual(1);
  });

  it('adapts to X within 280 characters and keeps 2 hashtags', async () => {
    const text = `${'word '.repeat(80)}#a #b #c`;
    const out = await run({ operation: 'ADAPT', text, platform: 'X', platformLimit: 280 });
    expect(out.text.length).toBeLessThanOrEqual(280);
    expect(out.notes.join(' ')).toContain('Shortened');
    const tags = await run({
      operation: 'ADAPT',
      text: 'Hi #a #b #c',
      platform: 'X',
      platformLimit: 280,
    });
    expect(tags.text).toBe('Hi #a #b');
  });

  it('adapts to Instagram and LinkedIn layouts', async () => {
    const ig = await run({
      operation: 'ADAPT',
      text: 'Hello #a world.',
      platform: 'INSTAGRAM',
      platformLimit: 2200,
    });
    expect(ig.text).toBe('Hello world.\n\n#a');
    const li = await run({
      operation: 'ADAPT',
      text: 'One. Two. Three.',
      platform: 'LINKEDIN',
      platformLimit: 3000,
    });
    expect(li.text).toBe('One.\n\nTwo.\n\nThree.');
  });

  it('truncates at a word boundary', () => {
    const out = truncateAtWord('alpha beta gamma delta', 12);
    expect(out.length).toBeLessThanOrEqual(12);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('validateAiResult', () => {
  const r = req({ operation: 'ADAPT', platform: 'X', platformLimit: 10 });
  it('accepts well-formed results', () => {
    expect(validateAiResult('CORRECT', { text: 'ok', notes: [] }, req({}))).toEqual({
      text: 'ok',
      notes: [],
    });
  });
  it('rejects wrong shapes', () => {
    expect(() => validateAiResult('CORRECT', 'text', req({}))).toThrow(AiInvalidResponseError);
    expect(() => validateAiResult('CORRECT', { text: '  ' }, req({}))).toThrow(
      AiInvalidResponseError,
    );
    expect(() => validateAiResult('CORRECT', { text: 'a', notes: [1] }, req({}))).toThrow(
      AiInvalidResponseError,
    );
    expect(() =>
      validateAiResult('REVIEW', { verdict: 'maybe', score: 5, issues: [] }, req({})),
    ).toThrow(AiInvalidResponseError);
    expect(() =>
      validateAiResult('REVIEW', { verdict: 'ready', score: 500, issues: [] }, req({})),
    ).toThrow(AiInvalidResponseError);
    expect(() => validateAiResult('ALTERNATIVES', { alternatives: [] }, req({}))).toThrow(
      AiInvalidResponseError,
    );
  });
  it('rejects an adaptation over the platform limit', () => {
    expect(() => validateAiResult('ADAPT', { text: 'x'.repeat(11), notes: [] }, r)).toThrow(
      AiInvalidResponseError,
    );
    expect(validateAiResult('ADAPT', { text: 'x'.repeat(10), notes: [] }, r)).toBeTruthy();
  });
  it('rejects too many alternatives', () => {
    const alts = Array.from({ length: 4 }, (_, i) => ({ label: `l${i}`, text: `t${i}` }));
    expect(() =>
      validateAiResult('ALTERNATIVES', { alternatives: alts }, req({ count: 3 })),
    ).toThrow(AiInvalidResponseError);
  });
});

describe('prompts', () => {
  it('has a template for every operation and fences the post text', () => {
    for (const operation of AI_OPERATIONS) {
      const p = buildPrompt(req({ operation, text: 'hello', platform: 'X', platformLimit: 280 }));
      expect(p.system).toContain('Schema');
      expect(p.user).toContain('<<<\nhello\n>>>');
      expect(p.version).toBe(AI_PROMPT_VERSION);
    }
  });
  it('rejects an unknown prompt version', () => {
    expect(() => buildPrompt(req({ promptVersion: 'writing-v0' }))).toThrow();
  });
});

describe('AiService', () => {
  const version = { id: 'v1', number: 1, content: 'teh post' };
  const prismaWith = (post: unknown) =>
    ({ post: { findFirst: async () => post } }) as unknown as PrismaService;
  const config = (timeout = 200) =>
    ({
      get: (k: string) => (k === 'AI_TIMEOUT_MS' ? timeout : undefined),
    }) as unknown as ConfigService;
  const post = { id: 'p1', status: 'DRAFT', versions: [version] };

  it('returns a suggestion tied to the current version and saves nothing', async () => {
    const service = new AiService(prismaWith(post), config(), provider);
    const out = await service.run('u1', 'p1', { operation: 'CORRECT' });
    expect(out).toMatchObject({
      baseVersionId: 'v1',
      editable: true,
      provider: 'mock',
      promptVersion: AI_PROMPT_VERSION,
      original: 'teh post',
      result: { text: 'The post' },
    });
  });

  it('404s for a post the user does not own', async () => {
    const service = new AiService(prismaWith(null), config(), provider);
    await expect(service.run('u2', 'p1', { operation: 'CORRECT' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('requires a platform to adapt and content to work on', async () => {
    const service = new AiService(prismaWith(post), config(), provider);
    await expect(service.run('u1', 'p1', { operation: 'ADAPT' })).rejects.toThrow(
      'platform is required',
    );
    const empty = new AiService(
      prismaWith({ ...post, versions: [{ ...version, content: '  ' }] }),
      config(),
      provider,
    );
    await expect(empty.run('u1', 'p1', { operation: 'CORRECT' })).rejects.toThrow('no content');
  });

  it('times out a slow provider', async () => {
    const slow = { name: 'slow', run: () => new Promise(() => undefined) };
    const service = new AiService(prismaWith(post), config(30), slow);
    await expect(service.run('u1', 'p1', { operation: 'CORRECT' })).rejects.toBeInstanceOf(
      GatewayTimeoutException,
    );
  });

  it('maps bad output and provider crashes to 502', async () => {
    const bad = new AiService(prismaWith(post), config(), {
      name: 'bad',
      run: async () => ({ nope: 1 }),
    });
    await expect(bad.run('u1', 'p1', { operation: 'CORRECT' })).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    const boom = new AiService(prismaWith(post), config(), {
      name: 'boom',
      run: async () => {
        throw new Error('secret detail');
      },
    });
    await expect(boom.run('u1', 'p1', { operation: 'CORRECT' })).rejects.toThrow(
      'The AI provider failed',
    );
  });

  it('marks suggestions on locked posts as not editable', async () => {
    const service = new AiService(prismaWith({ ...post, status: 'SCHEDULED' }), config(), provider);
    expect((await service.run('u1', 'p1', { operation: 'REVIEW' })).editable).toBe(false);
  });
});

describe('hashtags', () => {
  it('keeps existing tags and adds keywords without duplicates', async () => {
    const provider = new MockAIProvider();
    const result = (await provider.run({
      operation: 'HASHTAGS',
      text: 'Launching Social Media Studio today! #buildinpublic #buildinpublic',
      language: 'en',
      promptVersion: AI_PROMPT_VERSION,
    })) as { hashtags: string[] };
    expect(result.hashtags[0]).toBe('#buildinpublic');
    expect(new Set(result.hashtags.map((t) => t.toLowerCase())).size).toBe(result.hashtags.length);
    expect(result.hashtags.some((t) => t.toLowerCase().includes('studio'))).toBe(true);
    expect(result.hashtags.length).toBeLessThanOrEqual(10);
  });

  it('works on Arabic text', async () => {
    const provider = new MockAIProvider();
    const result = (await provider.run({
      operation: 'HASHTAGS',
      text: 'إطلاق مشروع جديد في القاهرة النهاردة',
      language: 'ar',
      promptVersion: AI_PROMPT_VERSION,
    })) as { hashtags: string[] };
    expect(result.hashtags.length).toBeGreaterThan(0);
    expect(result.hashtags.every((t) => t.startsWith('#'))).toBe(true);
  });

  it('validates the provider schema', () => {
    const request: AiRequest = {
      operation: 'HASHTAGS',
      text: 'x',
      language: 'en',
      promptVersion: AI_PROMPT_VERSION,
    };
    expect(() => validateAiResult('HASHTAGS', { hashtags: ['#ok', '#ok'] }, request)).not.toThrow();
    expect(() => validateAiResult('HASHTAGS', { hashtags: ['bad tag'] }, request)).toThrow();
    expect(() => validateAiResult('HASHTAGS', { hashtags: 'nope' }, request)).toThrow();
  });
});
