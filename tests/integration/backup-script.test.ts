/**
 * Integration tests for the backup mise task (.mise/tasks/backup.ts).
 *
 * Drives the real task via the real node binary against temporary HOME and
 * BACKUP_DIR directories with real SQLite snapshot files. Only tar/du run
 * as subprocesses (host coreutils on temporary files — no daemon).
 *
 * Category: integration — real subprocess (node task), temporary filesystem.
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
  home: string;
  jobsVol: string;
  artVol: string;
  backupDir: string;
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-task-'));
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
  const backupDir = path.join(fixtureRoot, 'backups');
  makeJobsDb(path.join(jobsVol, 'jobs.db'), 4);
  fs.mkdirSync(path.join(artVol, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(artVol, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(artVol, 'sub', 'b.txt'), 'world');
  // A stray jobs.db at the artifacts root (e.g. re-created by an old restore
  // copyTree) must never overwrite the snapshot: different row count (3 vs 4).
  makeJobsDb(path.join(artVol, 'jobs.db'), 3);
  fs.writeFileSync(path.join(artVol, 'jobs.db-wal'), 'stray wal');
  // A nested jobs.db is a legitimate artifact, not the snapshot: it stays.
  fs.writeFileSync(path.join(artVol, 'sub', 'jobs.db'), 'nested artifact');
  fs.mkdirSync(backupDir, { recursive: true });
  const olds: Array<[string, string]> = [
    ['summarize-yt-20200101-000000.tar.gz', '2020-01-01T00:00:00Z'],
    ['summarize-yt-20210101-000000.tar.gz', '2021-01-01T00:00:00Z'],
    ['summarize-yt-20220101-000000.tar.gz', '2022-01-01T00:00:00Z'],
  ];
  for (const [name, when] of olds) {
    const file = path.join(backupDir, name);
    fs.writeFileSync(file, 'old');
    const date = new Date(when);
    fs.utimesSync(file, date, date);
  }
  return { home, jobsVol, artVol, backupDir };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'backup.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: f.home,
      BACKUP_DIR: f.backupDir,
      BACKUP_KEEP: '2',
      MISE_METRICS: '0',
      METRICS_FILE: path.join(f.backupDir, 'metrics.jsonl'),
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function tarList(archive: string): string[] {
  const result = spawnSync('tar', ['tzf', archive], { encoding: 'utf8' });
  assert.equal(result.status, 0, `tar tzf ${archive} must succeed`);
  return (result.stdout ?? '').split('\n').filter(Boolean);
}

describe('backup task — happy path', () => {
  it('archives the snapshot + artifacts, prunes to 2 and reports 4 jobs', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    const archive = /Backed up 4 job\(s\) to (.+) \(\S+\), keeping the last 2 backups\./.exec(run.stdout)?.[1];
    assert.ok(archive !== undefined, `the report line must name the archive and size, got: ${run.stdout}`);
    assert.match(
      path.basename(archive),
      /^summarize-yt-\d{8}-\d{6}\.tar\.gz$/,
      'the archive name must carry the stamp',
    );
    const listing = tarList(archive);
    assert.ok(listing.includes('jobs.db'), `the archive must contain jobs.db, got: ${listing.join(', ')}`);
    assert.ok(
      listing.some((entry) => entry.endsWith('a.txt')),
      `the archive must contain artifacts, got: ${listing.join(', ')}`,
    );
    assert.ok(
      listing.some((entry) => entry.endsWith('b.txt')),
      `the archive must contain nested artifacts, got: ${listing.join(', ')}`,
    );
    const remaining = fs
      .readdirSync(f.backupDir)
      .filter((name) => name.endsWith('.tar.gz'))
      .sort();
    assert.deepEqual(
      remaining,
      [path.basename(archive), 'summarize-yt-20220101-000000.tar.gz'].sort(),
      'keep=2 must retain the fresh archive and the newest old one only',
    );
    const extractDir = path.join(f.backupDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    spawnSync('tar', ['xzf', archive, '-C', extractDir]);
    assert.equal(countJobs(path.join(extractDir, 'jobs.db')), 4, 'the archived snapshot must carry all 4 jobs');
  });

  it('never lets a stray jobs.db in the artifacts volume overwrite the snapshot', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const archive = /Backed up 4 job\(s\) to (.+) \(\S+\), keeping the last 2 backups\./.exec(run.stdout)?.[1];
    assert.ok(archive !== undefined, `the report line must name the archive, got: ${run.stdout}`);
    const listing = tarList(archive);
    assert.equal(
      listing.filter((entry) => entry === 'jobs.db').length,
      1,
      `the archive must hold exactly one top-level jobs.db (the snapshot), got: ${listing.join(', ')}`,
    );
    assert.equal(
      listing.filter((entry) => entry === './jobs.db' || entry === './jobs.db-wal' || entry === './jobs.db-shm').length,
      0,
      `no stray DB file from the artifacts root may be archived, got: ${listing.join(', ')}`,
    );
    assert.ok(listing.includes('./sub/jobs.db'), `a nested artifact jobs.db must stay, got: ${listing.join(', ')}`);
    const extractDir = path.join(f.backupDir, 'extract-stray');
    fs.mkdirSync(extractDir, { recursive: true });
    spawnSync('tar', ['xzf', archive, '-C', extractDir]);
    assert.equal(
      countJobs(path.join(extractDir, 'jobs.db')),
      4,
      'the archived jobs.db must be the 4-row snapshot, not the 3-row stray',
    );
    assert.equal(
      fs.readFileSync(path.join(extractDir, 'sub', 'jobs.db'), 'utf8'),
      'nested artifact',
      'the nested artifact must survive the round-trip',
    );
  });

  it('uses ~/.local/backups when BACKUP_DIR is unset', () => {
    const f = makeFixture();
    const run = runTask(f, { BACKUP_DIR: '' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const defaultDir = path.join(f.home, '.local', 'backups');
    const archives = fs.readdirSync(defaultDir).filter((name) => name.endsWith('.tar.gz'));
    assert.equal(archives.length, 1, 'exactly one archive must be created under the default dir');
    assert.ok(run.stdout.includes(defaultDir), 'the report must point at the default dir');
  });
});

describe('backup task — missing volume', () => {
  it('exits 1 with the up hint when the volume dirs do not exist', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.home, '.local', 'share'), { recursive: true, force: true });
    const run = runTask(f);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout: ${run.stdout}`);
    assert.ok(
      run.stderr.includes('not found — is the stack up? Run `mise run up` first.'),
      `stderr must explain the stack is down, got: ${run.stderr}`,
    );
  });
});
