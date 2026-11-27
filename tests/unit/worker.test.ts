/**
 * Unit tests — scripts/worker.ts (local pipeline worker task, phase 5 suite).
 *
 * Category: unit — option resolution and orchestration with stubbed deps.
 * The real worker stays manual (`mise run worker`).
 *
 * Why these exist: a wrong DATA_DIR/ARTIFACTS_DIR would point the local
 * worker at the container paths (/data, /artifacts) and lose the jobs DB
 * and every artifact, and a dropped note would send operators debugging
 * paid stages locally.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resolveWorkerOptions,
  runWorker,
  WORKER_ENTRY,
  type WorkerDeps,
  type WorkerOptions,
} from '../../scripts/worker.ts';

interface Stub {
  deps: WorkerDeps;
  calls: string[];
  out: string[];
  runStatus: number;
  mkdirThrowsOn: string | null;
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const out: string[] = [];
  const holder = { runStatus: 0, mkdirThrowsOn: null as string | null };
  const deps: WorkerDeps = {
    mkdirp: (path) => {
      calls.push(`mkdirp ${path}`);
      if (holder.mkdirThrowsOn === path) throw new Error('mkdir failed');
    },
    run: async (entry, env) => {
      calls.push(`run ${entry} DATA_DIR=${env.DATA_DIR} ARTIFACTS_DIR=${env.ARTIFACTS_DIR}`);
      return holder.runStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    out,
    get runStatus() {
      return holder.runStatus;
    },
    set runStatus(value: number) {
      holder.runStatus = value;
    },
    get mkdirThrowsOn() {
      return holder.mkdirThrowsOn;
    },
    set mkdirThrowsOn(value: string | null) {
      holder.mkdirThrowsOn = value;
    },
  };
}

const DEFAULTS: WorkerOptions = { dataDir: '.local/data', artifactsDir: '.local/artifacts' };

const NOTE_LINES = [
  'NOTE: paid stages decrypt the OpenRouter key from /secrets (a container mount); a local worker marks',
  '      transcribe/summarize jobs failed. Use this task to iterate on db.ts/worker.ts only.',
  '      For the real pipeline run: mise run up',
];

describe('worker — resolveWorkerOptions', () => {
  it('defaults to .local/data and .local/artifacts (the mise USAGE defaults)', () => {
    assert.deepEqual(resolveWorkerOptions({}), DEFAULTS);
  });

  it('prefers the mise usage_* values over the plain env vars', () => {
    assert.deepEqual(
      resolveWorkerOptions({
        usage_data_dir: '/tmp/d',
        usage_artifacts_dir: '/tmp/a',
        DATA_DIR: '/other/d',
        ARTIFACTS_DIR: '/other/a',
      }),
      { dataDir: '/tmp/d', artifactsDir: '/tmp/a' },
    );
  });

  it('falls back to DATA_DIR/ARTIFACTS_DIR when usage_* is absent (run outside mise)', () => {
    assert.deepEqual(resolveWorkerOptions({ DATA_DIR: '/tmp/d', ARTIFACTS_DIR: '/tmp/a' }), {
      dataDir: '/tmp/d',
      artifactsDir: '/tmp/a',
    });
  });

  it('treats empty values as unset (shell :-default semantics)', () => {
    assert.deepEqual(
      resolveWorkerOptions({ usage_data_dir: '', DATA_DIR: '', usage_artifacts_dir: '', ARTIFACTS_DIR: '' }),
      DEFAULTS,
    );
  });
});

describe('worker — runWorker', () => {
  it('creates both dirs, prints the notes and runs worker.ts with DATA_DIR/ARTIFACTS_DIR', async () => {
    const s = stubDeps();
    const status = await runWorker({ dataDir: '/tmp/d', artifactsDir: '/tmp/a' }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, [
      'mkdirp /tmp/d',
      'mkdirp /tmp/a',
      `run ${WORKER_ENTRY} DATA_DIR=/tmp/d ARTIFACTS_DIR=/tmp/a`,
    ]);
    assert.deepEqual(s.out, [...NOTE_LINES, 'Local worker: data=/tmp/d artifacts=/tmp/a']);
  });

  it('propagates the worker exit code', async () => {
    const s = stubDeps();
    s.runStatus = 3;
    const status = await runWorker({ dataDir: '/tmp/d', artifactsDir: '/tmp/a' }, s.deps);
    assert.equal(status, 3, `a worker exit of 3 must propagate, got ${status}`);
  });

  it('does not print or run the worker when creating the artifacts dir fails', async () => {
    const s = stubDeps();
    s.mkdirThrowsOn = '/tmp/a';
    await assert.rejects(runWorker({ dataDir: '/tmp/d', artifactsDir: '/tmp/a' }, s.deps), /mkdir failed/);
    assert.deepEqual(s.calls, ['mkdirp /tmp/d', 'mkdirp /tmp/a'], 'the worker must not run after a mkdir failure');
    assert.deepEqual(s.out, [], 'the notes must not print after a mkdir failure');
  });
});
