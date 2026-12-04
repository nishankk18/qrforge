/**
 * Fallback help search (used when the Pagefind index is missing, e.g. in `astro dev`, or fails to load): a tiny
 * title/description matcher over a JSON list embedded in /help. Pure so it can be unit tested; bundled into the page.
 */

/** Compact article record embedded in the page (short keys keep the HTML small). */
export interface SearchDoc {
  /** title */
  t: string;
  /** description */
  d: string;
  /** url */
  u: string;
  /** topic name */
  c: string;
}

/** Lower-case, strip accents and punctuation. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'my',
  'i',
  'is',
  'it',
  'and',
  'or',
  'for',
  'how',
  'do',
  'can',
  'what',
  'with',
]);

export function terms(query: string): string[] {
  const words = normalize(query).split(' ').filter(Boolean);
  const meaningful = words.filter((w) => !STOP_WORDS.has(w));
  return meaningful.length ? meaningful : words;
}

/**
 * Scores docs: title hits count 3, topic 2, description 1; a word also matches as a prefix ("print" → "printing").
 * Every query word must match somewhere. Returns the best `limit` docs, best first.
 */
export function searchDocs(docs: readonly SearchDoc[], query: string, limit = 10): SearchDoc[] {
  const words = terms(query);
  if (words.length === 0) return [];
  const scored: { doc: SearchDoc; score: number; index: number }[] = [];
  docs.forEach((doc, index) => {
    const fields = [
      { tokens: normalize(doc.t).split(' '), weight: 3 },
      { tokens: normalize(doc.c).split(' '), weight: 2 },
      { tokens: normalize(doc.d).split(' '), weight: 1 },
    ];
    let score = 0;
    for (const word of words) {
      let best = 0;
      for (const f of fields) {
        if (f.tokens.some((tok) => tok === word || (word.length >= 3 && tok.startsWith(word))))
          best = Math.max(best, f.weight);
      }
      if (best === 0) return; // every word must match
      score += best;
    }
    scored.push({ doc, score, index });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((s) => s.doc);
}
