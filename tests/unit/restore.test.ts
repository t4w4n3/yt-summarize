/**
 * Unit tests — scripts/restore.ts (volume restore, phase 5).
 *
 * Category: unit — pure helpers and the restore orchestration with stubbed
 * deps. The real stack stop/start stays manual (`mise run restore`).
 *
 * Why these exist: restore REPLACES both volumes — a wrong confirmation
 * check, a misdetected archive, or a skipped wipe would destroy live data
 * or restore garbage. The validation order and abort paths are pinned here.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  CONFIRM_PROMPT,
  createDefaultDeps,
  isRestoreAnswer,
  looksLikeBackup,
  parseRestoreArgs,
  type RestoreDeps,
  runRestore,
} from '../../scripts/restore.ts';

describe('restore — parseRestoreArgs', () => {
  const cases: Array<[string[], { file: string | null; yes: boolean }]> = [
    [[], { file: null, yes: false }],
    [['backup.tar.gz'], { file: 'backup.tar.gz', yes: false }],
    [['-y', 'backup.tar.gz'], { file: 'backup.tar.gz', yes: true }],
    [['backup.tar.gz', '--yes'], { file: 'backup.tar.gz', yes: true }],
    [['--yes', 'backup.tar.gz'], { file: 'backup.tar.gz', yes: true }],
    [['-y'], { file: null, yes: true }],
    [['backup.tar.gz', 'extra'], { file: 'backup.tar.gz', yes: false }],
  ];
  for (const [argv, expected] of cases) {
    it(`parseRestoreArgs(${JSON.stringify(argv)}) = ${JSON.stringify(expected)}`, () => {
      assert.deepEqual(parseRestoreArgs(argv), expected, `argv=${JSON.stringify(argv)}`);
    });
  }
});

describe('restore — isRestoreAnswer / looksLikeBackup', () => {
  it('accepts only the exact word restore (shell read trims IFS whitespace)', () => {
    assert.equal(isRestoreAnswer('restore'), true);
    assert.equal(isRestoreAnswer(' restore '), true, 'surrounding spaces must be trimmed like bash read');
    assert.equal(isRestoreAnswer('Restore'), false, 'the answer is case-sensitive');
    assert.equal(isRestoreAnswer('nope'), false);
    assert.equal(isRestoreAnswer(''), false);
  });

  it('requires a top-level jobs.db entry in the archive listing', () => {
    assert.equal(looksLikeBackup(['jobs.db', './a.txt']), true);
    assert.equal(looksLikeBackup(['jobs.db']), true);
    assert.equal(looksLikeBackup(['./jobs.db']), false, 'a nested path is not the top-level jobs.db');
    assert.equal(looksLikeBackup(['other.db']), false);
    assert.equal(looksLikeBackup([]), false);
  });
});

// --- Orchestration with stubbed deps ----------------------------------------

function stubDeps(): {
  deps: RestoreDeps;
  calls: string[];
  out: string[];
  err: string[];
  prompts: string[];
  answer: string;
} {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const prompts: string[] = [];
  const holder = { answer: 'restore' };
  const deps: RestoreDeps = {
    fileExists: () => true,
    listArchive: () => ['jobs.db', './a.txt'],
    prompt: async (message) => {
      prompts.push(message);
      return holder.answer;
    },
    stopStack: () => {
      calls.push('stop');
    },
    extractArchive: (archive, dest) => {
      calls.push(`extract ${archive} -> ${dest}`);
      return 0;
    },
    wipeDir: (dir) => {
      calls.push(`wipe ${dir}`);
    },
    copyFile: (src, dest) => {
      calls.push(`copy ${src} -> ${dest}`);
    },
    copyTree: (src, dest) => {
      calls.push(`copytree ${src} -> ${dest}`);
    },
    appExists: () => true,
    startStack: () => {
      calls.push('start');
      return 0;
    },
    upStack: () => {
      calls.push('up');
      return 0;
    },
    countJobs: () => 5,
    makeTmpDir: () => '/tmp/restore-tmp',
    removeDir: (path) => {
      calls.push(`rmdir ${path}`);
    },
    print: (line) => {
      out.push(line);
    },
    printErr: (line) => {
      err.push(line);
    },
  };
  return { deps, calls, out, err, prompts, answer: holder.answer };
}

describe('restore — wipeDir (real fs, best-effort)', () => {
  it('empties the directory but tolerates undeletable children', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'restore-wipe-'));
    try {
      fs.writeFileSync(join(dir, 'normal.txt'), 'x');
      const locked = join(dir, 'locked');
      fs.mkdirSync(locked);
      fs.writeFileSync(join(locked, 'inner.txt'), 'y');
      fs.chmodSync(locked, 0o555);
      createDefaultDeps().wipeDir(dir);
      assert.equal(fs.existsSync(join(dir, 'normal.txt')), false, 'deletable files must be removed');
      assert.equal(fs.existsSync(dir), true, 'the directory itself must be kept');
    } finally {
      fs.chmodSync(join(dir, 'locked'), 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('restore — copyTree (real fs)', () => {
  it('copies the artifact tree but never a top-level jobs.db snapshot into the artifacts volume', () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'restore-copy-'));
    try {
      const src = join(root, 'src');
      const dest = join(root, 'dest');
      fs.mkdirSync(join(src, 'sub'), { recursive: true });
      fs.writeFileSync(join(src, 'jobs.db'), 'snapshot');
      fs.writeFileSync(join(src, 'jobs.db-wal'), 'wal');
      fs.writeFileSync(join(src, 'a.txt'), 'artifact');
      fs.writeFileSync(join(src, 'sub', 'jobs.db'), 'nested artifact');
      createDefaultDeps().copyTree(src, dest);
      assert.equal(fs.readFileSync(join(dest, 'a.txt'), 'utf8'), 'artifact', 'artifacts must be copied');
      assert.equal(
        fs.readFileSync(join(dest, 'sub', 'jobs.db'), 'utf8'),
        'nested artifact',
        'a nested jobs.db is a legitimate artifact and must be copied',
      );
      assert.equal(
        fs.existsSync(join(dest, 'jobs.db')),
        false,
        'the snapshot must not land in the artifacts volume (it would overwrite the next backup snapshot)',
      );
      assert.equal(fs.existsSync(join(dest, 'jobs.db-wal')), false, 'a top-level DB sidecar must not be copied either');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('restore — runRestore verdict', () => {
  it('exits 1 when the archive file does not exist', async () => {
    const { deps, err, calls } = stubDeps();
    deps.fileExists = () => false;
    assert.equal(await runRestore('/nope.tar.gz', true, '/home/tester', deps), 1);
    assert.ok(err.includes('No such file: /nope.tar.gz'), `stderr: ${err.join(' | ')}`);
    assert.deepEqual(calls, [], 'the stack must not be touched for a missing archive');
  });

  it('exits 1 when the archive is unreadable or has no jobs.db', async () => {
    const unreadable = stubDeps();
    unreadable.deps.listArchive = () => null;
    assert.equal(await runRestore('/bad.tar.gz', true, '/home/tester', unreadable.deps), 1);
    assert.ok(
      unreadable.err.includes('/bad.tar.gz does not look like a summarize-yt backup (missing jobs.db).'),
      `stderr: ${unreadable.err.join(' | ')}`,
    );
    const empty = stubDeps();
    empty.deps.listArchive = () => ['./a.txt'];
    assert.equal(await runRestore('/bad2.tar.gz', true, '/home/tester', empty.deps), 1);
    assert.ok(empty.err.includes('/bad2.tar.gz does not look like a summarize-yt backup (missing jobs.db).'));
  });

  it('aborts without touching the stack when the answer is not restore', async () => {
    const { deps, prompts, calls, out } = stubDeps();
    deps.prompt = async (message) => {
      prompts.push(message);
      return 'nope';
    };
    assert.equal(await runRestore('/bk.tar.gz', false, '/home/tester', deps), 1);
    assert.deepEqual(prompts, [CONFIRM_PROMPT], 'the exact shell prompt must be shown');
    assert.ok(out.includes('Aborted.'), 'the abort message must be printed');
    assert.deepEqual(calls, [], 'the stack must not be stopped after an abort');
  });

  it('skips the prompt with --yes and restores both volumes, then starts the stack', async () => {
    const { deps, prompts, calls, out } = stubDeps();
    assert.equal(await runRestore('/bk.tar.gz', true, '/home/tester', deps), 0);
    assert.deepEqual(prompts, [], 'the prompt must be skipped with --yes');
    assert.deepEqual(calls, [
      'stop',
      'extract /bk.tar.gz -> /tmp/restore-tmp',
      'wipe /home/tester/.local/share/containers/storage/volumes/summarize-yt_jobs-data/_data',
      'copy /tmp/restore-tmp/jobs.db -> /home/tester/.local/share/containers/storage/volumes/summarize-yt_jobs-data/_data/jobs.db',
      'wipe /home/tester/.local/share/containers/storage/volumes/summarize-yt_artifacts/_data',
      'copytree /tmp/restore-tmp -> /home/tester/.local/share/containers/storage/volumes/summarize-yt_artifacts/_data',
      'start',
      'rmdir /tmp/restore-tmp',
    ]);
    assert.ok(out.includes("[restore] stopping the stack (containers may stay down if they don't exist)..."));
    assert.ok(out.includes('[restore] starting the stack...'));
    assert.ok(out.includes('Restored 5 job(s) from /bk.tar.gz.'), `stdout: ${out.join(' | ')}`);
  });

  it('creates the stack (up -d) when the app container does not exist yet', async () => {
    const { deps, calls, out } = stubDeps();
    deps.appExists = () => false;
    assert.equal(await runRestore('/bk.tar.gz', true, '/home/tester', deps), 0);
    assert.ok(calls.includes('up'), '`up -d` must be used when the app container is absent');
    assert.ok(out.includes('[restore] creating and starting the stack...'));
  });

  it('propagates a stack start failure and still removes the temp dir', async () => {
    const { deps, calls } = stubDeps();
    deps.startStack = () => {
      calls.push('start');
      return 3;
    };
    assert.equal(await runRestore('/bk.tar.gz', true, '/home/tester', deps), 3, 'the start exit code must propagate');
    assert.ok(calls.includes('rmdir /tmp/restore-tmp'), 'the temp dir must be removed even on failure');
  });
});
