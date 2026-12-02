import type { TextLanguage } from './ai.types.js';

const ARABIC = /[\u0600-\u06FF\u0750-\u077F]/g;
const LATIN = /[A-Za-z]/g;

/** Rough script-based detection, enough to pick rules and flag mixed text. */
export function detectLanguage(text: string): TextLanguage {
  const arabic = (text.match(ARABIC) ?? []).length;
  const latin = (text.match(LATIN) ?? []).length;
  if (arabic === 0 && latin === 0) return 'unknown';
  if (arabic > 0 && latin > 0) {
    const minor = Math.min(arabic, latin) / (arabic + latin);
    // A stray brand name or hashtag does not make a post "mixed".
    if (minor < 0.1) return arabic > latin ? 'ar' : 'en';
    return 'mixed';
  }
  return arabic > 0 ? 'ar' : 'en';
}
