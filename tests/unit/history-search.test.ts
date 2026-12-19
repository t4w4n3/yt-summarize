/**
 * Unit tests for the pure history-search core (HISTORY-SEARCH).
 * Expected values are literals from .ticket/specifications.md.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSearchIndex,
  foldWord,
  parseQuery,
  type SearchableNote,
  searchIndex,
  tokenize,
  tokenMatchesKeyword,
} from '../../src/domain/search/history-search.ts';

describe('history search — fold and tokenize (S6, S7)', () => {
  it('folds accents and capitals away', () => {
    assert.equal(foldWord('Mémoire'), 'memoire', 'foldWord("Mémoire") must be "memoire"');
    assert.equal(foldWord('MEMOIRE'), 'memoire', 'foldWord("MEMOIRE") must be "memoire"');
    assert.equal(foldWord('IA'), 'ia', 'foldWord("IA") must be "ia"');
  });

  it('splits words on apostrophes and hyphens, keeping offsets', () => {
    const text = "l'attention durable, deep-learning";
    const tokens = tokenize(text);
    assert.deepEqual(
      tokens.map((t) => t.folded),
      ['l', 'attention', 'durable', 'deep', 'learning'],
      'tokens of "l\'attention durable, deep-learning" must split on punctuation',
    );
    for (const token of tokens) {
      assert.equal(
        text.slice(token.start, token.end),
        token.original,
        `token ${token.original} must slice back to itself`,
      );
    }
  });

  it('keeps NFD combining accents inside one token (S6)', () => {
    const tokens = tokenize('me\u0301moire');
    assert.deepEqual(
      tokens.map((t) => t.folded),
      ['memoire'],
      'tokenize(NFD "mémoire") must stay one folded token',
    );
  });
});

describe('history search — query parsing (S5b, S20)', () => {
  it('removes tool words and dedupes folded keywords', () => {
    assert.deepEqual(
      parseQuery('mémoire de travail').keywords,
      ['memoire', 'travail'],
      'parseQuery("mémoire de travail") must drop "de"',
    );
    assert.deepEqual(
      parseQuery('Mémoire mémoire').keywords,
      ['memoire'],
      'parseQuery("Mémoire mémoire") must dedupe to one keyword',
    );
  });

  it('counts words before tool removal', () => {
    const parsed = parseQuery('de le the');
    assert.deepEqual(parsed.keywords, [], 'parseQuery("de le the") must keep no keyword');
    assert.equal(parsed.wordCount, 3, 'parseQuery("de le the") wordCount must be 3');
  });
});

describe('history search — match rule (S8-S12)', () => {
  it('matches exactly after folding', () => {
    assert.equal(tokenMatchesKeyword('memoire', 'memoire', true), true, '"memoire" must match "memoire"');
    assert.equal(tokenMatchesKeyword('ia', 'ia', true), true, '"ia" must match "ia"');
  });

  it('gives no typo tolerance to keywords of 3 letters or less', () => {
    assert.equal(tokenMatchesKeyword('ib', 'ia', true), false, '"ib" must not match "ia" (short word stays exact)');
    assert.equal(
      tokenMatchesKeyword('lac', 'las', true),
      false,
      '"lac" (3) must not match "las" (short word stays exact)',
    );
  });

  it('forgives one wrong letter up to 7 letters, two from 8 letters', () => {
    assert.equal(tokenMatchesKeyword('travail', 'travaix', true), true, '"travail" (7) must forgive one wrong letter');
    assert.equal(
      tokenMatchesKeyword('memoire', 'memxxre', true),
      false,
      '"memoire" (7) must not forgive two wrong letters',
    );
    assert.equal(
      tokenMatchesKeyword('attention', 'attentixx', true),
      true,
      '"attention" (9) must forgive two wrong letters',
    );
    assert.equal(tokenMatchesKeyword('attenton', 'attention', true), true, '"attenton" must match "attention"');
  });

  it('matches by common root in fr/en notes only', () => {
    assert.equal(
      tokenMatchesKeyword('apprentissage', 'apprendre', true),
      true,
      '"apprentissage" must root-match "apprendre"',
    );
    assert.equal(
      tokenMatchesKeyword('apprentissage', 'apprend', true),
      true,
      '"apprentissage" must root-match "apprend"',
    );
    assert.equal(tokenMatchesKeyword('memories', 'memory', true), true, '"memories" must root-match "memory"');
    assert.equal(
      tokenMatchesKeyword('aprendizaje', 'aprender', false),
      false,
      '"aprendizaje" must not root-match "aprender" without the root rule',
    );
    assert.equal(
      tokenMatchesKeyword('attenton', 'attendu', true),
      false,
      '"attenton" must not root-match "attendu" (shared prefix is not a root)',
    );
  });
});

const N1: SearchableNote = {
  id: 'n1',
  title: 'Mémoire et attention',
  lang: 'fr',
  markdown: "La mémoire de travail soutient l'attention durable. Apprendre chaque semaine.",
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const N2: SearchableNote = {
  id: 'n2',
  title: 'Cuisine facile',
  lang: 'fr',
  markdown: "Les mémoires gustatives se forment quand on apprend à cuisiner. L'attention du chef compte.",
  createdAt: '2026-02-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
};
const N3: SearchableNote = {
  id: 'n3',
  title: 'Attention sélective',
  lang: 'fr',
  markdown: 'La mémoire sensorielle capte le signal.',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
};
const ES: SearchableNote = {
  id: 'es',
  title: 'Spanish study',
  lang: 'es',
  markdown: 'Aprender es bueno.',
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
};

describe('history search — index search (S4, S5, S13, S14)', () => {
  const index = buildSearchIndex([N1, N2, N3, ES]);

  it('requires every keyword and ranks by title count then newest', () => {
    const page = searchIndex(index, 'attention mémoire', 10, 0);
    assert.equal(page.state, 'ok', 'state for "attention mémoire" must be ok');
    assert.equal(page.total, 3, 'total for "attention mémoire" must be 3');
    assert.deepEqual(
      page.hits.map((h) => h.note.id),
      ['n1', 'n3', 'n2'],
      'order for "attention mémoire" must be n1 (2 title words), n3 (1), n2 (0)',
    );
  });

  it('pages through ranked results', () => {
    const page2 = searchIndex(index, 'attention mémoire', 2, 2);
    assert.equal(page2.total, 3, 'page 2 total must stay 3');
    assert.deepEqual(
      page2.hits.map((h) => h.note.id),
      ['n2'],
      'page 2 with limit 2 offset 2 must be [n2]',
    );
  });

  it('answers no-match and tool-words-only states', () => {
    assert.equal(
      searchIndex(index, 'quantique mémoire', 10, 0).state,
      'no-match',
      '"quantique mémoire" must be no-match',
    );
    assert.equal(
      searchIndex(index, 'de le the', 10, 0).state,
      'tool-words-only',
      '"de le the" must be tool-words-only',
    );
    assert.equal(searchIndex(index, '!!!', 10, 0).state, 'no-match', '"!!!" must be no-match');
  });

  it('does not root-match a Spanish note', () => {
    const page = searchIndex(index, 'aprendizaje', 10, 0);
    assert.equal(page.total, 0, '"aprendizaje" must find nothing (Spanish note, no root rule)');
  });
});

describe('history search — excerpts (S15, S16, S17)', () => {
  const index = buildSearchIndex([N1, N2]);

  it('marks the first body occurrence per keyword, in note form', () => {
    const page = searchIndex(index, 'mémoire attention', 10, 0);
    const hit = page.hits.find((h) => h.note.id === 'n1');
    assert.ok(hit, '"mémoire attention" must contain n1');
    assert.equal(hit.excerpts.length, 2, 'n1 must carry 2 excerpts');
    assert.ok(
      hit.excerpts[0]?.includes('**mémoire** de travail'),
      `first excerpt must mark mémoire, got ${hit.excerpts[0]}`,
    );
    assert.ok(
      hit.excerpts[1]?.includes('**attention** durable'),
      `second excerpt must mark attention, got ${hit.excerpts[1]}`,
    );
  });

  it('marks the derived note form on a root match', () => {
    const page = searchIndex(index, 'mémoire', 10, 0);
    const hit = page.hits.find((h) => h.note.id === 'n2');
    assert.ok(hit, '"mémoire" must contain n2');
    assert.ok(
      hit.excerpts.some((e) => e.includes('**mémoires**')),
      `n2 excerpt must mark "mémoires", got ${JSON.stringify(hit.excerpts)}`,
    );
  });

  it('gives no excerpt for a title-only keyword', () => {
    const titled: SearchableNote = { ...N1, id: 't1', title: 'Zéphyr unique', markdown: 'Un texte sans le mot.' };
    const page = searchIndex(buildSearchIndex([titled]), 'zéphyr', 10, 0);
    assert.deepEqual(page.hits[0]?.excerpts, [], 'title-only keyword must carry an empty excerpts array');
  });
});
