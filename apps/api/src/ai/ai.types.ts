import type { Platform } from '@prisma/client';

/** Bump when any prompt template or the response schema changes. */
export const AI_PROMPT_VERSION = 'writing-v2';

export const AI_OPERATIONS = [
  'CORRECT',
  'IMPROVE',
  'REVIEW',
  'EXPLAIN',
  'ALTERNATIVES',
  'ADAPT',
  'HASHTAGS',
] as const;
export type AiOperation = (typeof AI_OPERATIONS)[number];

export type TextLanguage = 'ar' | 'en' | 'mixed' | 'unknown';

export const MAX_ALTERNATIVES = 5;
export const DEFAULT_ALTERNATIVES = 3;

/** What a provider receives. The text is always the current saved draft. */
export interface AiRequest {
  operation: AiOperation;
  text: string;
  language: TextLanguage;
  promptVersion: string;
  /** Required for ADAPT, optional context for REVIEW. */
  platform?: Platform;
  /** Character limit of `platform`, when set. */
  platformLimit?: number;
  /** Number of alternatives wanted (ALTERNATIVES only). */
  count?: number;
}

export interface TextResult {
  text: string;
  notes: string[];
}

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ReviewIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
}

export interface ReviewResult {
  verdict: 'ready' | 'needs_changes';
  /** 0 to 100. */
  score: number;
  issues: ReviewIssue[];
}

export interface ExplainResult {
  summary: string;
  tone: 'neutral' | 'excited' | 'questioning';
  language: TextLanguage;
  wordCount: number;
  sentenceCount: number;
  hashtags: string[];
  mentions: string[];
  urls: string[];
}

export interface Alternative {
  label: string;
  text: string;
}

export interface AlternativesResult {
  alternatives: Alternative[];
}

export interface HashtagsResult {
  /** Ready-to-append hashtags, each starting with #. */
  hashtags: string[];
  notes: string[];
}

export type AiResult =
  TextResult | ReviewResult | ExplainResult | AlternativesResult | HashtagsResult;

/**
 * A writing provider. It returns `unknown` on purpose: whatever a model sends
 * back is untrusted until `validateAiResult` has checked it.
 */
export interface AIWritingProvider {
  readonly name: string;
  run(request: AiRequest, options: { signal: AbortSignal }): Promise<unknown>;
}

export const AI_PROVIDER = Symbol('AI_PROVIDER');
