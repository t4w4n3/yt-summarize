/**
 * Unit tests — scripts/backup.ts (volume backup, phase 5).
 *
 * Category: unit — pure helpers and the backup orchestration with stubbed
 * deps. countJobs/snapshotDb are exercised against a real temporary SQLite
 * file (node:sqlite, no daemon involved).
 *
 * Why these exist: a backup that silently tars the wrong directory, prunes
 * the newest archives instead of the oldest, or snapshots a WAL-torn copy
 * would only be discovered at restore time — the worst moment. The prune
 * order, stamp and snapshot consistency are pinned here.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  type BackupDeps,
  backupStamp,
  countJobs,
  pruneCandidates,
  resolveBackupEnv,
  runBackup,
  snapshotDb,
  volumePaths,
} from '../../scripts/backup.ts';

function makeJobsDb(path: string, rows: number): void {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE jobs (id INTEGER)');
  const insert = db.prepare('INSERT INTO jobs VALUES (?)');
  for (let i = 0; i < rows; i++) insert.run(i);
  db.close();
}

describe('backup — resolveBackupEnv / volumePaths / backupStamp', () => {
  it('defaults to ~/.local/backups and keeps 10 archives', () => {
    assert.deepEqual(resolveBackupEnv({}, '/home/tester'), {
      backupDir: '/home/tester/.local/backups',
      keep: 10,
    });
  });

  it('honours BACKUP_DIR / BACKUP_KEEP overrides', () => {
    assert.deepEqual(resolveBackupEnv({ BACKUP_DIR: '/bk', BACKUP_KEEP: '2' }, '/home/tester'), {
      backupDir: '/bk',
      keep: 2,
    });
  });

  it('treats a non-numeric or empty KEEP as the default and clamps negatives to 0', () => {
    assert.equal(resolveBackupEnv({ BACKUP_KEEP: 'abc' }, '/h').keep, 10, 'non-numeric KEEP must default to 10');
    assert.equal(resolveBackupEnv({ BACKUP_KEEP: '' }, '/h').keep, 10, 'empty KEEP must default to 10');
    assert.equal(resolveBackupEnv({ BACKUP_KEEP: '0' }, '/h').keep, 0, 'KEEP=0 must keep zero');
    assert.equal(resolveBackupEnv({ BACKUP_KEEP: '-3' }, '/h').keep, 0, 'a negative KEEP must clamp to 0');
  });

  it('volumePaths points at the compose volume data dirs', () => {
    assert.deepEqual(volumePaths('/home/tester'), {
      jobsVol: '/home/tester/.local/share/containers/storage/volumes/summarize-yt_jobs-data/_data',
      artVol: '/home/tester/.local/share/containers/storage/volumes/summarize-yt_artifacts/_data',
    });
  });

  it('backupStamp formats local time as YYYYMMDD-HHMMSS', () => {
    assert.equal(backupStamp(new Date(2026, 10, 26, 14, 30, 5)), '20261126-143005');
    assert.equal(backupStamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102-030405');
  });

  it('backupStamp uses the local timezone, not UTC (child with TZ=Pacific/Kiritimati)', () => {
    // 2026-01-02T03:04:05Z is 17:04:05 in Kiritimati (UTC+14): a UTC
    // formatter would print 030405, the shell `date` prints 170405.
    const script = `import { backupStamp } from ${JSON.stringify(new URL('../../scripts/backup.ts', import.meta.url).href)}; console.log(backupStamp(new Date('2026-01-02T03:04:05Z')));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'Pacific/Kiritimati' },
    });
    assert.equal(result.status, 0, `child node must succeed; stderr: ${result.stderr}`);
    assert.equal((result.stdout ?? '').trim(), '20260102-170405', 'stamp must follow the local TZ, not UTC');
  });
});

describe('backup — pruneCandidates', () => {
  const entries = [
    { path: '/bk/a', mtimeMs: 100 },
    { path: '/bk/b', mtimeMs: 300 },
    { path: '/bk/c', mtimeMs: 200 },
    { path: '/bk/d', mtimeMs: 500 },
    { path: '/bk/e', mtimeMs: 400 },
  ];

  it('keeps the newest by mtime and prunes the rest', () => {
    assert.deepEqual(pruneCandidates(entries, 2), ['/bk/b', '/bk/c', '/bk/a'], 'keep=2 must keep d,e and prune b,c,a');
  });

  it('prunes nothing when keep covers every archive', () => {
    assert.deepEqual(pruneCandidates(entries, 10), []);
  });

  it('prunes everything when keep is 0', () => {
    assert.deepEqual(pruneCandidates(entries, 0), ['/bk/d', '/bk/e', '/bk/b', '/bk/c', '/bk/a']);
  });

  it('returns an empty list for no archives', () => {
    assert.deepEqual(pruneCandidates([], 10), []);
  });
});

describe('backup — countJobs / snapshotDb (real SQLite)', () => {
  it('counts jobs rows in a real database file', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'backup-count-'));
    try {
      const dbPath = join(dir, 'jobs.db');
      makeJobsDb(dbPath, 3);
      assert.equal(countJobs(dbPath), 3, 'a 3-row jobs table must count 3');
      makeJobsDb(join(dir, 'empty.db'), 0);
      assert.equal(countJobs(join(dir, 'empty.db')), 0, 'an empty jobs table must count 0');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('snapshotDb sees every WAL row while the source connection is still open', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'backup-snap-'));
    try {
      const source = join(dir, 'jobs.db');
      // WAL mode with the source connection held open, as when the app runs:
      // a raw file copy would miss the uncheckpointed rows.
      const live = new DatabaseSync(source);
      live.exec('PRAGMA journal_mode=WAL; CREATE TABLE jobs (id INTEGER);');
      const insert = live.prepare('INSERT INTO jobs VALUES (?)');
      for (let i = 0; i < 5; i++) insert.run(i);
      const dest = join(dir, 'snapshot.db');
      snapshotDb(source, dest);
      live.close();
      assert.equal(countJobs(dest), 5, 'the snapshot must carry every WAL row');
      assert.equal(fs.existsSync(`${dest}-wal`), false, 'the snapshot must be a single self-contained file');
      assert.equal(fs.existsSync(`${dest}-shm`), false, 'the snapshot must be a single self-contained file');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- Orchestration with stubbed deps ----------------------------------------

function stubDeps(): {
  deps: BackupDeps;
  calls: string[];
  out: string[];
  err: string[];
  deleted: string[];
} {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const deleted: string[] = [];
  const dirs = new Set([
    '/home/tester/.local/share/containers/storage/volumes/summarize-yt_jobs-data/_data',
    '/home/tester/.local/share/containers/storage/volumes/summarize-yt_artifacts/_data',
  ]);
  const deps: BackupDeps = {
    dirExists: (path) => dirs.has(path),
    mkdirp: (path) => {
      calls.push(`mkdirp ${path}`);
    },
    snapshotDb: (source, dest) => {
      calls.push(`snapshot ${source} -> ${dest}`);
    },
    createArchive: (archive, tmpDir, artifactsDir) => {
      calls.push(`tar -> ${archive} (jobs from ${tmpDir}, artifacts from ${artifactsDir})`);
      return 0;
    },
    listBackups: (dir) => {
      calls.push(`list ${dir}`);
      return [
        { path: '/bk/old1', mtimeMs: 100 },
        { path: '/bk/old2', mtimeMs: 200 },
        { path: '/bk/newest', mtimeMs: 300 },
      ];
    },
    deleteFile: (path) => {
      deleted.push(path);
    },
    countJobs: () => 7,
    duHuman: () => '12M',
    makeTmpDir: () => '/tmp/tmp-backup',
    removeDir: (path) => {
      calls.push(`rmdir ${path}`);
    },
    now: () => new Date(2026, 10, 26, 14, 30, 5),
    print: (line) => {
      out.push(line);
    },
    printErr: (line) => {
      err.push(line);
    },
  };
  return { deps, calls, out, err, deleted };
}

describe('backup — runBackup verdict', () => {
  it('snapshots, archives, prunes the oldest and reports the count and size', () => {
    const { deps, calls, out, deleted } = stubDeps();
    const code = runBackup({ backupDir: '/bk', keep: 2 }, '/home/tester', deps);
    assert.equal(code, 0, 'a healthy backup must exit 0');
    assert.ok(calls.includes('mkdirp /bk'), 'the backup dir must be created first');
    assert.ok(
      calls.some((call) => call.startsWith('tar -> /bk/summarize-yt-20261126-143005.tar.gz')),
      `the archive must carry the stamped name, calls: ${calls.join(' | ')}`,
    );
    assert.deepEqual(deleted, ['/bk/old1'], 'keep=2 with 3 old archives must prune only the oldest');
    assert.deepEqual(
      out,
      ['Backed up 7 job(s) to /bk/summarize-yt-20261126-143005.tar.gz (12M), keeping the last 2 backups.'],
      'the report line must match the shell message exactly',
    );
    assert.ok(calls.includes('rmdir /tmp/tmp-backup'), 'the temp dir must be removed');
  });

  it('exits 1 with the up hint when a volume directory is missing', () => {
    const { deps, err } = stubDeps();
    deps.dirExists = () => false;
    const code = runBackup({ backupDir: '/bk', keep: 10 }, '/home/tester', deps);
    assert.equal(code, 1, 'a missing volume must exit 1');
    assert.equal(
      err[0],
      'Volume /home/tester/.local/share/containers/storage/volumes/summarize-yt_jobs-data/_data not found — is the stack up? Run `mise run up` first.',
      `stderr: ${err.join(' | ')}`,
    );
  });

  it('removes the temp dir even when the snapshot fails', () => {
    const { deps, calls } = stubDeps();
    deps.snapshotDb = () => {
      throw new Error('snapshot boom');
    };
    assert.throws(() => runBackup({ backupDir: '/bk', keep: 10 }, '/home/tester', deps), /snapshot boom/);
    assert.ok(calls.includes('rmdir /tmp/tmp-backup'), 'the temp dir must be removed even on failure');
  });
});
