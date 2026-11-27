/**
 * Integration tests for the restore mise task (.mise/tasks/restore.ts).
 *
 * Drives the real task via the real node binary against a temporary HOME
 * (fake volumes), a real backup archive and fake podman/podman-compose
 * binaries. The confirmation stdin is injected via spawn input.
 * The real stack stop/start stays manual (`mise run restore`).
 *
 * Category: integration — real subprocess (node task), faked podman.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { countJobs } from '../../scripts/backup.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

interface Fixture {
  bin: string;
  home: string;
  jobsVol: string;
  artVol: string;
  archive: string;
  state: string;
}

let fixtureRoot: string | undefined;

afterEach(() => {
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function makeJobsDb(dbPath: string, rows: number): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE jobs (id INTEGER)');
  const insert = db.prepare('INSERT INTO jobs VALUES (?)');
  for (let i = 0; i < rows; i++) insert.run(i);
  db.close();
}

function makeFixture(): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const home = path.join(fixtureRoot, 'home');
  const jobsVol = path.join(
    home,
    '.local',
    'share',
    'containers',
    'storage',
    'volumes',
    'summarize-yt_jobs-data',
    '_data',
  );
  const artVol = path.join(
    home,
    '.local',
    'share',
    'containers',
    'storage',
    'volumes',
    'summarize-yt_artifacts',
    '_data',
  );
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  // Live (stale) volumes.
  makeJobsDb(path.join(jobsVol, 'jobs.db'), 2);
  fs.mkdirSync(artVol, { recursive: true });
  fs.writeFileSync(path.join(artVol, 'stale.txt'), 'stale');
  // A backup archive in the exact backup.sh layout: jobs.db + artifact tree.
  const staging = path.join(fixtureRoot, 'staging');
  const artSource = path.join(fixtureRoot, 'artifacts');
  makeJobsDb(path.join(staging, 'jobs.db'), 5);
  fs.mkdirSync(artSource, { recursive: true });
  fs.writeFileSync(path.join(artSource, 'new.txt'), 'new');
  // Old archives may carry a stray ./jobs.db from the artifacts root (the
  // backup-layout twin of the snapshot): 1 row vs the snapshot's 5.
  makeJobsDb(path.join(artSource, 'jobs.db'), 1);
  fs.writeFileSync(path.join(artSource, 'jobs.db-wal'), 'stray wal');
  fs.mkdirSync(path.join(artSource, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(artSource, 'sub', 'jobs.db'), 'nested artifact');
  const archive = path.join(fixtureRoot, 'summarize-yt-20261126-143005.tar.gz');
  const tar = spawnSync('tar', ['czf', archive, '-C', staging, 'jobs.db', '-C', artSource, '.']);
  assert.equal(tar.status, 0, 'fixture tar must succeed');
  fs.writeFileSync(
    path.join(bin, 'podman'),
    [
      '#!/bin/sh',
      'echo "$@" >> "$FAKE_STATE/podman.log"',
      'if [ "$1" = "ps" ]; then if [ "$FAKE_APP" = "1" ]; then echo summarize-yt_app_1; fi; exit 0; fi',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, 'podman-compose'),
    ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/compose.log"', 'exit 0'].join('\n'),
    { mode: 0o755 },
  );
  return { bin, home, jobsVol, artVol, archive, state };
}

function runTask(
  f: Fixture,
  args: string[],
  options: { input?: string; env?: Record<string, string> } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'restore.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    input: options.input,
    env: {
      ...process.env,
      HOME: f.home,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      FAKE_APP: '1',
      MISE_METRICS: '0',
      METRICS_FILE: path.join(f.state, 'metrics.jsonl'),
      ...options.env,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function logOf(f: Fixture, name: string): string {
  try {
    return fs.readFileSync(path.join(f.state, name), 'utf8');
  } catch {
    return '';
  }
}

describe('restore task — happy path', () => {
  it('restores both volumes with --yes and starts the stack', () => {
    const f = makeFixture();
    const run = runTask(f, [f.archive, '--yes']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(countJobs(path.join(f.jobsVol, 'jobs.db')), 5, 'the restored DB must carry the backup rows');
    assert.equal(fs.existsSync(path.join(f.artVol, 'stale.txt')), false, 'stale artifacts must be wiped');
    assert.equal(fs.readFileSync(path.join(f.artVol, 'new.txt'), 'utf8'), 'new', 'restored artifacts must be copied');
    assert.ok(run.stdout.includes(`Restored 5 job(s) from ${f.archive}.`), `verdict missing: ${run.stdout}`);
    assert.ok(logOf(f, 'compose.log').includes('stop'), 'the stack must be stopped first');
    assert.ok(logOf(f, 'compose.log').includes('start'), 'an existing stack must be started, not re-created');
  });

  it('restores the snapshot (not a stray ./jobs.db) and never recreates a DB in the artifacts volume', () => {
    const f = makeFixture();
    const run = runTask(f, [f.archive, '--yes']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.equal(
      countJobs(path.join(f.jobsVol, 'jobs.db')),
      5,
      'the restored DB must be the 5-row snapshot, not the 1-row stray ./jobs.db',
    );
    assert.equal(
      fs.existsSync(path.join(f.artVol, 'jobs.db')),
      false,
      'the artifacts volume must not gain a top-level jobs.db from the snapshot',
    );
    assert.equal(
      fs.existsSync(path.join(f.artVol, 'jobs.db-wal')),
      false,
      'the artifacts volume must not gain a stray jobs.db-wal',
    );
    assert.equal(
      fs.readFileSync(path.join(f.artVol, 'sub', 'jobs.db'), 'utf8'),
      'nested artifact',
      'a nested artifact jobs.db must be restored as-is',
    );
  });

  it('recreates the stack (up -d) when the app container is absent', () => {
    const f = makeFixture();
    const run = runTask(f, [f.archive, '-y'], { env: { FAKE_APP: '0' } });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    const composeLog = logOf(f, 'compose.log');
    assert.ok(composeLog.includes('up -d'), `up -d must be used, log: ${composeLog}`);
    assert.ok(!composeLog.includes('start'), `start must not be used, log: ${composeLog}`);
    assert.ok(run.stdout.includes('[restore] creating and starting the stack...'));
  });

  it('restores after typing "restore" at the prompt (stdin injected)', () => {
    const f = makeFixture();
    const run = runTask(f, [f.archive], { input: 'restore\n' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(countJobs(path.join(f.jobsVol, 'jobs.db')), 5, 'the restored DB must carry the backup rows');
  });
});

describe('restore task — validation and abort', () => {
  it('exits 1 when the archive file does not exist', () => {
    const f = makeFixture();
    const run = runTask(f, [path.join(f.state, 'nope.tar.gz'), '--yes']);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout: ${run.stdout}`);
    assert.ok(run.stderr.includes('No such file:'), `stderr must name the missing file, got: ${run.stderr}`);
  });

  it('exits 1 when the archive has no jobs.db', () => {
    const f = makeFixture();
    const badDir = path.join(f.state, 'bad');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'other.txt'), 'x');
    const badArchive = path.join(f.state, 'bad.tar.gz');
    spawnSync('tar', ['czf', badArchive, '-C', badDir, '.']);
    const run = runTask(f, [badArchive, '--yes']);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout: ${run.stdout}`);
    assert.ok(
      run.stderr.includes('does not look like a summarize-yt backup'),
      `stderr must explain, got: ${run.stderr}`,
    );
  });

  it('aborts without touching the volumes when the answer is wrong', () => {
    const f = makeFixture();
    const run = runTask(f, [f.archive], { input: 'nope\n' });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout: ${run.stdout}`);
    assert.ok(run.stdout.includes('Aborted.'), 'the abort message must be printed');
    assert.equal(countJobs(path.join(f.jobsVol, 'jobs.db')), 2, 'the live DB must be untouched after an abort');
    assert.equal(
      fs.existsSync(path.join(f.artVol, 'stale.txt')),
      true,
      'live artifacts must be untouched after an abort',
    );
    assert.ok(!logOf(f, 'compose.log').includes('stop'), 'the stack must not be stopped after an abort');
  });
});
