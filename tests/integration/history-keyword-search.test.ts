/**
 * Acceptance tests for keyword search in History (.ticket/specifications.md):
 * GET /api/jobs against the real app server on an ephemeral port + a seeded
 * temp SQLite DB. Done jobs are seeded straight to done with crafted bodies;
 * H is failed and must never appear. Each test carries its Spec trace line.
 */

import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-search-data-'));
const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-search-art-'));
process.env.DATA_DIR = dataDir;
process.env.ARTIFACTS_DIR = artifactsDir;

const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'a0000000-0000-4000-8000-000000000002';
const C = 'a0000000-0000-4000-8000-000000000003';
const D = 'a0000000-0000-4000-8000-000000000004';
const E = 'a0000000-0000-4000-8000-000000000005';
const F = 'a0000000-0000-4000-8000-000000000006';
const G = 'a0000000-0000-4000-8000-000000000007';
const H = 'a0000000-0000-4000-8000-000000000008';
const K = 'a0000000-0000-4000-8000-000000000009';
const M = 'a0000000-0000-4000-8000-000000000010';
const N = 'a0000000-0000-4000-8000-000000000011';

const dbMod = await import('../../src/infrastructure/outbound/sqlite/job-store.ts');

let port = 0;
let base = '';
let child: ChildProcess | undefined;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/jobs/nonexistent`);
      if (res.status === 404) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`server did not come up at ${base}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  const db = dbMod.openDatabase();
  const seed: Array<[string, string, string, string, string, string | null]> = [
    [
      A,
      'Mémoire et attention',
      'fr',
      '2026-01-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA1',
      "## Résumé\n\nLa mémoire de travail soutient l'attention durable. Apprendre chaque semaine renforce la mémoire.",
    ],
    [
      B,
      'Cuisine facile',
      'fr',
      '2026-02-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA2',
      "Les mémoires gustatives se forment quand on apprend à cuisiner. L'attention du chef compte.",
    ],
    [
      C,
      'Memory and learning',
      'en',
      '2026-03-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA3',
      'Durable memory grows with spaced repetition. Learning by retrieval beats rereading.',
    ],
    [
      D,
      'Deep learning basics',
      'en',
      '2026-04-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA4',
      'Deep-learning models need data. Attention mechanisms dominate modern architectures.',
    ],
    [
      E,
      'Running fast',
      'en',
      '2026-05-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA5',
      'Running runners run daily. The learning curve is steep.',
    ],
    [
      F,
      'Spanish study',
      'es',
      '2026-06-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA6',
      'Aprender es bueno. La atención plena ayuda.',
    ],
    [
      G,
      'Quantique pour tous',
      'fr',
      '2026-07-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA7',
      "La mécanique quantique explique les particules. L'IA aide les chercheurs.",
    ],
    [H, 'Mémoire ratée', 'fr', '2026-08-01T00:00:00.000Z', 'https://youtu.be/AAAAAAAAAA8', null],
    [
      K,
      'Attention sélective',
      'fr',
      '2026-09-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAAA9',
      'La mémoire sensorielle capte le signal. La concentration demande un effort.',
    ],
    [
      M,
      'Zéphyr unique',
      'fr',
      '2026-10-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAA10',
      'Un texte sans le mot rare attendu.',
    ],
    [
      N,
      'Modèles profonds',
      'fr',
      '2026-11-01T00:00:00.000Z',
      'https://youtu.be/AAAAAAAAA11',
      'Le deep-learning moderne utilise des réseaux.',
    ],
  ];
  for (const [id, , lang, , url] of seed) {
    dbMod.createJob(db, id, url, url.slice(-11), lang);
  }
  for (const [id, title, , , , body] of seed) {
    dbMod.claimNextJob(db);
    if (body === null) dbMod.markFailed(db, id, 'boom', 'summarizing');
    else dbMod.markDone(db, id, title, body);
  }
  for (const [id, , , createdAt] of seed) {
    db.prepare('UPDATE jobs SET created_at = ? WHERE id = ?').run(createdAt, id);
  }
  dbMod.closeDatabase(db);

  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn('node', ['src/infrastructure/inbound/http.ts'], {
    cwd: path.join(import.meta.dirname, '..', '..'),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ARTIFACTS_DIR: artifactsDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (d: Buffer) => process.stderr.write(`[server] ${d}`));
  await waitForServer();
});

after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      child?.once('exit', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(artifactsDir, { recursive: true, force: true });
});

type JobHit = { jobId: string; title?: string; excerpts?: string[] };
type SearchBody = { jobs: JobHit[]; total: number; hasMore: boolean; searchState?: string };

async function search(q: string, extra = ''): Promise<SearchBody> {
  const res = await fetch(`${base}/api/jobs?q=${encodeURIComponent(q)}${extra}`);
  assert.equal(res.status, 200, `q=${JSON.stringify(q)} must be 200, got ${res.status}`);
  return (await res.json()) as SearchBody;
}

function ids(body: SearchBody): string[] {
  return body.jobs.map((j) => j.jobId);
}

describe('history keyword search — matching (specifications.md)', () => {
  // Spec: HISTORY-SEARCH S4 S5 (D3) — two keywords in any order, body words count
  it('finds notes holding both keywords anywhere, in any order', async () => {
    const body = await search('attention mémoire');
    assert.deepEqual(ids(body), [A, K, B], 'q="attention mémoire" must return A (2 title words), K (1), B (0)');
    assert.equal(body.total, 3, 'q="attention mémoire" total must be 3');
    assert.equal(body.searchState, 'ok', 'q="attention mémoire" searchState must be ok');
  });

  // Spec: HISTORY-SEARCH S4 (D2) — a title word alone finds its note
  it('finds a note by a word that stands only in its title', async () => {
    const body = await search('zéphyr');
    assert.deepEqual(ids(body), [M], 'q="zéphyr" must return only the Zéphyr note');
    assert.equal(body.searchState, 'ok', 'q="zéphyr" searchState must be ok');
  });

  // Spec: HISTORY-SEARCH S6 (D4) — accents and capitals never block a match
  it('matches without accents and in capitals', async () => {
    const body = await search('MEMOIRE');
    assert.deepEqual(ids(body), [A, K, B], 'q="MEMOIRE" must match "mémoire" and "mémoires" notes A, K, B');
  });

  // Spec: HISTORY-SEARCH S7 (D17) — apostrophe splits the word in the note
  it('matches a word behind an apostrophe in the note', async () => {
    const body = await search('attention durable');
    assert.deepEqual(ids(body), [A], 'q="attention durable" must return only A ("l\'attention durable" in its body)');
  });

  // Spec: HISTORY-SEARCH S7 (D17) — hyphen splits the word in the note
  it('matches two keywords held by one hyphenated word in the note', async () => {
    const body = await search('deep learning');
    assert.deepEqual(ids(body), [D, N], 'q="deep learning" must return D (title) then N (body "deep-learning")');
  });

  // Spec: HISTORY-SEARCH S8 (D7) — derived French form matches by common root
  it('matches "apprentissage" against a body that says "apprend"', async () => {
    const body = await search('apprentissage');
    assert.deepEqual(ids(body), [B, A], 'q="apprentissage" must return B then A (no title word, newest first)');
  });

  // Spec: HISTORY-SEARCH S8 (D7) — base French form matches a derived note word
  it('matches "apprendre" against title and body forms', async () => {
    const body = await search('apprendre');
    assert.deepEqual(ids(body), [B, A], 'q="apprendre" must return B then A (no title word, newest first)');
  });

  // Spec: HISTORY-SEARCH S8 S11 (D7, D22) — English plural matches by common root; folded "mémoires" is within two letters
  it('matches "memories" against "memory"', async () => {
    const body = await search('memories');
    assert.deepEqual(ids(body), [C, B], 'q="memories" must return C (title, by root), then B (body "mémoires", S11)');
  });

  // Spec: HISTORY-SEARCH S9 (D18) — no root matching in a Spanish note
  it('does not apply root matching to a Spanish note', async () => {
    const body = await search('aprendizaje');
    assert.deepEqual(ids(body), [], 'q="aprendizaje" must return nothing (Spanish "aprender" is no root match)');
    assert.equal(body.searchState, 'no-match', 'q="aprendizaje" searchState must be no-match');
  });

  // Spec: HISTORY-SEARCH S10 (D22) — one-letter typo on a 4-7 letter keyword
  it('forgives one wrong letter in "attenton" for "attention"', async () => {
    const body = await search('attenton');
    assert.deepEqual(
      ids(body),
      [K, A, D, B],
      'q="attenton" must return K, A (title), then D, B (body), newest first inside each count',
    );
  });

  // Spec: HISTORY-SEARCH S11 (D22) — two-letter typo on a keyword of 8+ letters
  it('forgives two wrong letters in a long keyword', async () => {
    const body = await search('concentrason');
    assert.deepEqual(ids(body), [K], 'q="concentrason" must return only K ("concentration" in its body)');
  });

  // Spec: HISTORY-SEARCH S12 (D15) — a two-letter keyword matches exactly
  it('matches a two-letter keyword exactly, capitals folded', async () => {
    const body = await search('ia');
    assert.deepEqual(ids(body), [G], 'q="ia" must return only G ("IA" in its body)');
  });

  // Spec: HISTORY-SEARCH S12 (D15) — a typo in a short keyword does not match
  it('does not forgive a typo in a two-letter keyword', async () => {
    const body = await search('ib');
    assert.deepEqual(ids(body), [], 'q="ib" must return nothing (short words stay exact)');
    assert.equal(body.searchState, 'no-match', 'q="ib" searchState must be no-match');
  });

  // Spec: HISTORY-SEARCH S5b (D11) — tool words inside a search do not block
  it('ignores the tool word in "mémoire de travail"', async () => {
    const body = await search('mémoire de travail');
    assert.deepEqual(ids(body), [A], 'q="mémoire de travail" must return only A ("de" ignored)');
  });

  // Spec: HISTORY-SEARCH S20 (D13) — tool words only: no result, own state
  it('answers tool-words-only when only tool words remain', async () => {
    const body = await search('de le the');
    assert.deepEqual(ids(body), [], 'q="de le the" must return no job');
    assert.equal(body.total, 0, 'q="de le the" total must be 0');
    assert.equal(body.searchState, 'tool-words-only', 'q="de le the" searchState must be tool-words-only');
  });

  // Spec: HISTORY-SEARCH S19 (D9) — no note holds every keyword
  it('answers no-match when no note holds every keyword', async () => {
    const body = await search('quantique mémoire');
    assert.deepEqual(ids(body), [], 'q="quantique mémoire" must return nothing (no note holds both)');
    assert.equal(body.searchState, 'no-match', 'q="quantique mémoire" searchState must be no-match');
  });

  // Spec: HISTORY-SEARCH S13 (D14) — title keyword count first, then newest
  it('orders by title keyword count, then newest first', async () => {
    const body = await search('mémoire attention');
    assert.deepEqual(ids(body), [A, K, B], 'order must be A (2 title words), K (1, newest), B (0)');
  });

  // Spec: HISTORY-SEARCH S14 — ranked pagination continues in the same order
  it('pages through ranked results with limit and offset', async () => {
    const page1 = await search('mémoire attention', '&limit=2&offset=0');
    assert.deepEqual(ids(page1), [A, K], 'page 1 of q="mémoire attention" must be [A, K]');
    assert.equal(page1.total, 3, 'page 1 total must be 3');
    assert.equal(page1.hasMore, true, 'page 1 hasMore must be true');
    const page2 = await search('mémoire attention', '&limit=2&offset=2');
    assert.deepEqual(ids(page2), [B], 'page 2 of q="mémoire attention" must be [B]');
    assert.equal(page2.hasMore, false, 'page 2 hasMore must be false');
  });

  // Spec: HISTORY-SEARCH S15 S17 (D10, D29) — one excerpt per body keyword, matched form marked
  it('returns one marked excerpt per keyword that stands in the body', async () => {
    const body = await search('mémoire attention');
    const a = body.jobs.find((j) => j.jobId === A);
    assert.ok(a, `q="mémoire attention" must contain A, got ${ids(body).join(',')}`);
    assert.equal(
      a.excerpts?.length,
      2,
      `A must carry exactly 2 excerpts (mémoire, attention), got ${JSON.stringify(a.excerpts)}`,
    );
    assert.ok(
      a.excerpts?.[0]?.includes('**mémoire** de travail'),
      `first excerpt must contain "**mémoire** de travail", got ${JSON.stringify(a.excerpts?.[0])}`,
    );
    assert.ok(
      a.excerpts?.[1]?.includes('**attention** durable'),
      `second excerpt must contain "**attention** durable", got ${JSON.stringify(a.excerpts?.[1])}`,
    );
  });

  // Spec: HISTORY-SEARCH S17 (D29) — excerpt shows the note form, not the typed form
  it('marks the note word form in the excerpt on a root match', async () => {
    const body = await search('mémoire');
    const b = body.jobs.find((j) => j.jobId === B);
    assert.ok(b, `q="mémoire" must contain B, got ${ids(body).join(',')}`);
    assert.ok(
      b.excerpts?.some((e) => e.includes('**mémoires** gustatives')),
      `B excerpt must contain "**mémoires** gustatives", got ${JSON.stringify(b.excerpts)}`,
    );
  });

  // Spec: HISTORY-SEARCH S16 (D10) — a title-only keyword has no excerpt
  it('returns an empty excerpts array for a title-only keyword', async () => {
    const body = await search('zéphyr');
    const m = body.jobs.find((j) => j.jobId === M);
    assert.ok(m, `q="zéphyr" must contain M, got ${ids(body).join(',')}`);
    assert.deepEqual(m.excerpts, [], 'M must carry an empty excerpts array (keyword only in its title)');
  });

  // Spec: HISTORY-SEARCH S22 (D12) — a note seeded before the server starts is searchable
  it('finds the oldest seeded note by a body word', async () => {
    const body = await search('travail');
    assert.deepEqual(ids(body), [A], 'q="travail" must return only A, the oldest seeded note');
  });

  // Spec: HISTORY-SEARCH S4 (D1) — a failed job never appears in search results
  it('never returns the failed job', async () => {
    const body = await search('ratée');
    assert.deepEqual(ids(body), [], 'q="ratée" must return nothing (the failed job H holds the word in its title)');
    assert.equal(body.searchState, 'no-match', 'q="ratée" searchState must be no-match');
  });

  // Spec: HISTORY-SEARCH S3b (D28) — no query: state none, newest first as today
  it('answers searchState none with no query', async () => {
    const res = await fetch(`${base}/api/jobs`);
    assert.equal(res.status, 200, 'GET /api/jobs with no query must be 200');
    const body = (await res.json()) as SearchBody;
    assert.equal(body.searchState, 'none', 'no-query searchState must be none');
    assert.deepEqual(ids(body).slice(0, 3), [N, M, K], 'no-query order must start with the newest done notes N, M, K');
    assert.equal(ids(body).includes(H), false, 'no-query list must not contain the failed job H');
  });

  // Spec: HISTORY-SEARCH S23 (D23, D26) — a note finished after the server starts is searchable (fingerprint refresh; the five-minute bound itself is manual check M1)
  it('finds a note that finishes after the server started', async () => {
    const lateId = 'a0000000-0000-4000-8000-000000000012';
    const db = dbMod.openDatabase();
    try {
      dbMod.createJob(db, lateId, 'https://youtu.be/AAAAAAAAA12', 'AAAAAAAAA12', 'en');
      dbMod.claimNextJob(db);
      dbMod.markDone(db, lateId, 'Late note', 'The xylophone rings at noon.');
    } finally {
      dbMod.closeDatabase(db);
    }
    const body = await search('xylophone');
    assert.deepEqual(ids(body), [lateId], 'q="xylophone" must find the note finished after the server started');
    assert.equal(body.searchState, 'ok', 'q="xylophone" searchState must be ok');
  });
});
