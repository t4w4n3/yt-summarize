/**
 * Integration test for the intake queue cap (todo.md audit: "ni plafond de file").
 *
 * The app is spawned with MAX_ACTIVE_JOBS=1 and a high rate limit, so the
 * second *distinct* video is rejected with 429 while the first is queued.
 * A duplicate of the queued video is still deduplicated (200) — it does not
 * consume a new slot — and retrying a failed job is also refused while the
 * queue is full. No worker runs, so the first job stays queued throughout.
 *
 * Category: integration — real HTTP + real SQLite, no paid stages.
 */

import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-queue-data-'));
const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-queue-art-'));
process.env.DATA_DIR = dataDir;
process.env.ARTIFACTS_DIR = artifactsDir;

const FAILED_ID = '33333333-3333-4333-8333-333333333333';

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

function summarize(id11: string): Promise<Response> {
  return fetch(`${base}/api/summarize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `https://youtu.be/${id11}` }),
  });
}

before(async () => {
  const db = dbMod.openDatabase();
  dbMod.createJob(db, FAILED_ID, 'https://youtu.be/AAAAAAAAAAA');
  dbMod.claimNextJob(db);
  dbMod.markFailed(db, FAILED_ID, 'boom', 'summarizing');
  dbMod.closeDatabase(db);

  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn('node', ['src/infrastructure/inbound/http.ts'], {
    cwd: path.join(import.meta.dirname, '..', '..'),
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      ARTIFACTS_DIR: artifactsDir,
      RATE_LIMIT_MAX: '100',
      RATE_LIMIT_WINDOW_MS: '60000',
      MAX_ACTIVE_JOBS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer();
});

after(() => {
  child?.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(artifactsDir, { recursive: true, force: true });
});

describe('server — intake queue cap', () => {
  it('rejects a second distinct video with 429 while one job is active', async () => {
    const first = await summarize('BBBBBBBBBBB');
    assert.equal(first.status, 201, `first summarize must be 201, got ${first.status}`);
    const second = await summarize('CCCCCCCCCCC');
    assert.equal(
      second.status,
      429,
      `second distinct summarize with MAX_ACTIVE_JOBS=1 must be 429, got ${second.status}`,
    );
    const body = (await second.json()) as { error?: string };
    assert.match(
      body.error ?? '',
      /queue is full/i,
      `429 body must explain the queue is full, got ${JSON.stringify(body)}`,
    );
  });

  it('still deduplicates a duplicate of the active video instead of rejecting it', async () => {
    const dupe = await summarize('BBBBBBBBBBB');
    assert.equal(dupe.status, 200, `duplicate of the queued video must be deduplicated (200), got ${dupe.status}`);
    const body = (await dupe.json()) as { deduped?: boolean };
    assert.equal(body.deduped, true, 'duplicate response must carry deduped=true');
  });

  it('rejects retrying a failed job while the queue is full', async () => {
    const res = await fetch(`${base}/api/jobs/${FAILED_ID}/retry`, { method: 'POST' });
    assert.equal(res.status, 429, `retry with a full queue must be 429, got ${res.status}`);
  });
});
