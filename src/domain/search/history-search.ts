/**
 * Keyword search over finished study notes (HISTORY-SEARCH).
 * Pure domain core: fold, tokenize, match, rank, excerpt.
 * The inbound adapter owns the in-memory index instance; this module
 * only builds and searches plain data.
 */

export interface SearchableNote {
  readonly id: string;
  readonly title: string | null;
  readonly lang: string | null;
  readonly markdown: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Token {
  readonly original: string;
  readonly folded: string;
  readonly start: number;
  readonly end: number;
}

export type SearchState = 'ok' | 'no-match' | 'tool-words-only';

export interface ParsedQuery {
  readonly keywords: readonly string[];
  readonly wordCount: number;
}

export interface SearchHit {
  readonly note: SearchableNote;
  readonly excerpts: readonly string[];
  readonly titleCount: number;
}

export interface SearchPage {
  readonly state: SearchState;
  readonly total: number;
  readonly hits: readonly SearchHit[];
}

interface IndexEntry {
  readonly note: SearchableNote;
  readonly allowRoot: boolean;
  readonly titleFolded: readonly string[];
  readonly bodyTokens: readonly Token[];
  readonly bodyFoldedUnique: readonly string[];
}

export interface SearchIndex {
  readonly entries: readonly IndexEntry[];
}

// Folded common tool words (fr + en), including the elided articles
// that tokenization frees from "l'attention" / "dassistant".
const TOOL_WORDS = new Set([
  'de',
  'le',
  'la',
  'les',
  'des',
  'du',
  'un',
  'une',
  'et',
  'au',
  'aux',
  'en',
  'dans',
  'sur',
  'l',
  'd',
  'a',
  'an',
  'the',
  'and',
  'of',
  'to',
  'in',
  'is',
]);

/** Lowercase and strip accents, for comparison only. */
export function foldWord(word: string): string {
  return word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

/** Split text into letter/digit tokens, keeping original offsets. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    const original = match[0];
    const start = match.index;
    tokens.push({ original, folded: foldWord(original), start, end: start + original.length });
  }
  return tokens;
}

/** Tokenize a query, drop tool words, dedupe folded keywords in order. */
export function parseQuery(query: string): ParsedQuery {
  const tokens = tokenize(query);
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (TOOL_WORDS.has(token.folded) || seen.has(token.folded)) continue;
    seen.add(token.folded);
    keywords.push(token.folded);
  }
  return { keywords, wordCount: tokens.length };
}

function typoTolerance(keywordLength: number): number {
  if (keywordLength <= 3) return 0;
  if (keywordLength <= 7) return 1;
  return 2;
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let length = 0;
  while (length < limit && a[length] === b[length]) length += 1;
  return length;
}

function editDistance(a: string, b: string): number {
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * Does one folded keyword match one folded note word?
 * Exact after folding, then the root-prefix rule (fr/en notes),
 * then the typo tolerance for the keyword length.
 */
export function tokenMatchesKeyword(keyword: string, word: string, allowRoot: boolean): boolean {
  if (keyword === word) return true;
  if (allowRoot) {
    const prefix = commonPrefixLength(keyword, word);
    const shorter = Math.min(keyword.length, word.length);
    const longPrefix = prefix >= 6 && prefix * 5 >= shorter * 3;
    const tightPrefix = prefix === 5 && prefix * 5 >= shorter * 4;
    if (longPrefix || tightPrefix) return true;
  }
  const tolerance = typoTolerance(keyword.length);
  if (tolerance === 0 || Math.abs(keyword.length - word.length) > tolerance) return false;
  return editDistance(keyword, word) <= tolerance;
}

function allowRootFor(note: SearchableNote): boolean {
  const lang = (note.lang ?? 'en').trim().toLowerCase();
  return lang === 'fr' || lang === 'en';
}

/** Build the in-memory search index from done-note rows. */
export function buildSearchIndex(notes: readonly SearchableNote[]): SearchIndex {
  const entries = notes.map((note) => {
    const bodyTokens = tokenize(note.markdown ?? '');
    return {
      note,
      allowRoot: allowRootFor(note),
      titleFolded: tokenize(note.title ?? '').map((t) => t.folded),
      bodyTokens,
      bodyFoldedUnique: [...new Set(bodyTokens.map((t) => t.folded))],
    };
  });
  return { entries };
}

function buildExcerpt(markdown: string, tokens: readonly Token[], matchIndex: number): string {
  const from = Math.max(0, matchIndex - 6);
  const to = Math.min(tokens.length, matchIndex + 7);
  const first = tokens[from];
  const last = tokens[to - 1];
  const matched = tokens[matchIndex];
  if (!first || !last || !matched) return '';
  const before = markdown.slice(first.start, matched.start).replaceAll('*', '');
  const after = markdown.slice(matched.end, last.end).replaceAll('*', '');
  return `${before}**${matched.original}**${after}`;
}

function descending(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/**
 * Search the index: every keyword in title or body, ranked by title
 * keyword count then newest first, sliced by offset/limit.
 */
export function searchIndex(index: SearchIndex, query: string, limit: number, offset: number): SearchPage {
  const { keywords, wordCount } = parseQuery(query);
  if (keywords.length === 0) {
    return { state: wordCount > 0 ? 'tool-words-only' : 'no-match', total: 0, hits: [] };
  }
  const matched: Array<{ entry: IndexEntry; titleCount: number }> = [];
  for (const entry of index.entries) {
    let titleCount = 0;
    let holdsEveryKeyword = true;
    for (const keyword of keywords) {
      const inTitle = entry.titleFolded.some((word) => tokenMatchesKeyword(keyword, word, entry.allowRoot));
      const inBody = entry.bodyFoldedUnique.some((word) => tokenMatchesKeyword(keyword, word, entry.allowRoot));
      if (!inTitle && !inBody) {
        holdsEveryKeyword = false;
        break;
      }
      if (inTitle) titleCount += 1;
    }
    if (holdsEveryKeyword) matched.push({ entry, titleCount });
  }
  matched.sort(
    (a, b) =>
      b.titleCount - a.titleCount ||
      descending(a.entry.note.createdAt, b.entry.note.createdAt) ||
      descending(a.entry.note.updatedAt, b.entry.note.updatedAt) ||
      descending(a.entry.note.id, b.entry.note.id),
  );
  const hits = matched.slice(offset, offset + limit).map(({ entry, titleCount }) => {
    const markdown = entry.note.markdown ?? '';
    const excerpts: string[] = [];
    for (const keyword of keywords) {
      const at = entry.bodyTokens.findIndex((t) => tokenMatchesKeyword(keyword, t.folded, entry.allowRoot));
      if (at >= 0) excerpts.push(buildExcerpt(markdown, entry.bodyTokens, at));
    }
    return { note: entry.note, excerpts, titleCount };
  });
  return { state: matched.length > 0 ? 'ok' : 'no-match', total: matched.length, hits };
}
