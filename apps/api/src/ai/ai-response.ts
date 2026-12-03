import type {
  AiOperation,
  AiRequest,
  AiResult,
  AlternativesResult,
  ExplainResult,
  HashtagsResult,
  ReviewResult,
  TextResult,
} from './ai.types.js';
import { MAX_ALTERNATIVES } from './ai.types.js';

export class AiInvalidResponseError extends Error {}

const MAX_NOTES = 20;
const MAX_ISSUES = 30;

function fail(message: string): never {
  throw new AiInvalidResponseError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max)
    fail(`${field} must be a list of at most ${max}`);
  if (!value.every((v) => typeof v === 'string')) fail(`${field} must contain only strings`);
  return value as string[];
}

function textResult(raw: Record<string, unknown>, request: AiRequest): TextResult {
  if (typeof raw.text !== 'string' || raw.text.trim().length === 0)
    fail('text must be a non-empty string');
  if (
    request.platformLimit &&
    request.operation === 'ADAPT' &&
    raw.text.length > request.platformLimit
  ) {
    fail(`text is longer than the ${request.platformLimit} character limit`);
  }
  return { text: raw.text, notes: strings(raw.notes ?? [], 'notes', MAX_NOTES) };
}

function reviewResult(raw: Record<string, unknown>): ReviewResult {
  if (raw.verdict !== 'ready' && raw.verdict !== 'needs_changes') fail('verdict is invalid');
  if (
    typeof raw.score !== 'number' ||
    !Number.isFinite(raw.score) ||
    raw.score < 0 ||
    raw.score > 100
  ) {
    fail('score must be a number from 0 to 100');
  }
  if (!Array.isArray(raw.issues) || raw.issues.length > MAX_ISSUES)
    fail('issues must be a short list');
  const issues: ReviewResult['issues'] = raw.issues.map((item: unknown) => {
    if (!isRecord(item)) fail('issue must be an object');
    const { code, severity, message } = item;
    if (typeof code !== 'string' || typeof message !== 'string')
      fail('issue code and message must be strings');
    if (severity !== 'error' && severity !== 'warning' && severity !== 'info')
      fail('issue severity is invalid');
    return { code, severity, message };
  });
  return { verdict: raw.verdict, score: raw.score, issues };
}

function explainResult(raw: Record<string, unknown>): ExplainResult {
  if (typeof raw.summary !== 'string' || raw.summary.length === 0) fail('summary must be a string');
  if (raw.tone !== 'neutral' && raw.tone !== 'excited' && raw.tone !== 'questioning')
    fail('tone is invalid');
  const language = raw.language;
  if (language !== 'ar' && language !== 'en' && language !== 'mixed' && language !== 'unknown') {
    fail('language is invalid');
  }
  for (const key of ['wordCount', 'sentenceCount'] as const) {
    const n = raw[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0)
      fail(`${key} must be a whole number`);
  }
  return {
    summary: raw.summary,
    tone: raw.tone,
    language,
    wordCount: raw.wordCount as number,
    sentenceCount: raw.sentenceCount as number,
    hashtags: strings(raw.hashtags ?? [], 'hashtags', 100),
    mentions: strings(raw.mentions ?? [], 'mentions', 100),
    urls: strings(raw.urls ?? [], 'urls', 100),
  };
}

function alternativesResult(raw: Record<string, unknown>, request: AiRequest): AlternativesResult {
  const max = Math.min(request.count ?? MAX_ALTERNATIVES, MAX_ALTERNATIVES);
  if (
    !Array.isArray(raw.alternatives) ||
    raw.alternatives.length < 1 ||
    raw.alternatives.length > max
  ) {
    fail(`alternatives must have between 1 and ${max} items`);
  }
  const alternatives = raw.alternatives.map((item: unknown) => {
    if (!isRecord(item)) fail('alternative must be an object');
    if (
      typeof item.label !== 'string' ||
      typeof item.text !== 'string' ||
      item.text.trim().length === 0
    ) {
      fail('alternative needs a label and non-empty text');
    }
    return { label: item.label, text: item.text };
  });
  return { alternatives };
}

function hashtagsResult(raw: Record<string, unknown>): HashtagsResult {
  const items = raw.hashtags;
  if (!Array.isArray(items)) fail('hashtags must be an array');
  const hashtags: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') fail('each hashtag must be a string');
    const tag = item.trim();
    if (!/^#[\p{L}\p{N}_]{1,60}$/u.test(tag)) fail(`invalid hashtag ${tag}`);
    if (!hashtags.includes(tag)) hashtags.push(tag);
  }
  if (hashtags.length > 10) fail('too many hashtags');
  const notes = strings(raw.notes ?? [], 'notes', MAX_NOTES);
  return { hashtags, notes };
}

/** Checks a provider's raw output against the schema of the operation. */
export function validateAiResult(
  operation: AiOperation,
  raw: unknown,
  request: AiRequest,
): AiResult {
  if (!isRecord(raw)) fail('response must be a JSON object');
  switch (operation) {
    case 'CORRECT':
    case 'IMPROVE':
    case 'ADAPT':
      return textResult(raw, request);
    case 'REVIEW':
      return reviewResult(raw);
    case 'EXPLAIN':
      return explainResult(raw);
    case 'ALTERNATIVES':
      return alternativesResult(raw, request);
    case 'HASHTAGS':
      return hashtagsResult(raw);
  }
}
