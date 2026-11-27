/**
 * Integration tests for the lint-shell mise task (.mise/tasks/lint-shell.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT with fake `git`, `shellcheck` and `shfmt`
 * binaries. The real runs stay manual (`mise run lint-shell`).
 *
 * Category: integration — real subprocess (node task), faked git/tools.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');

interface Fixture {
  bin: string;
  root: string;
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

function makeFixture(): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-shell-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.sh'), '#!/bin/sh\necho hi\n');
  fs.writeFileSync(path.join(root, 'plain.yaml'), 'a: 1\n');
  fs.writeFileSync(path.join(state, 'git-files.txt'), 'a.sh\nplain.yaml\n');
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('git', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/git.log"', 'cat "$FAKE_STATE/git-files.txt"']);
  writeFake('shellcheck', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/shellcheck.log"', 'exit $FAKE_SC_EXIT']);
  writeFake('shfmt', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/shfmt.log"', 'exit $FAKE_SHFMT_EXIT']);
  return { bin, root, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const env: Record<string, string> = {
    ...process.env,
    PATH: `${f.bin}:${process.env.PATH ?? ''}`,
    MISE_PROJECT_ROOT: f.root,
    FAKE_STATE: f.state,
    MISE_METRICS: '0',
    FAKE_SC_EXIT: '0',
    FAKE_SHFMT_EXIT: '0',
    usage_fix: '',
    usage_changed: '',
    usage_files: '',
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint-shell.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readState(f: Fixture, name: string): string {
  const file = path.join(f.state, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('lint-shell task', () => {
  it('runs shellcheck then shfmt diff over the tracked shell scripts', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const scLog = readState(f, 'shellcheck.log');
    assert.ok(scLog.includes('--severity=style'), `shellcheck must run at style severity, got: ${scLog}`);
    assert.ok(scLog.includes('--enable=all'), `all optional checks must be enabled, got: ${scLog}`);
    assert.ok(scLog.includes('SC2250'), `the repo exclusions must be passed, got: ${scLog}`);
    assert.ok(scLog.includes('a.sh') && !scLog.includes('plain.yaml'), `only shell files, got: ${scLog}`);
    const fmtLog = readState(f, 'shfmt.log');
    assert.ok(fmtLog.includes('-i 2 -ci -bn -d a.sh'), `shfmt must diff, got: ${fmtLog}`);
    assert.ok(run.stdout.includes('shellcheck OK (1 file(s))'), `got: ${run.stdout}`);
    assert.ok(run.stdout.includes('shfmt OK (no diff)'), `got: ${run.stdout}`);
  });

  it('rewrites with shfmt -w and --fix', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_fix: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(readState(f, 'shfmt.log').includes('-w a.sh'), `shfmt must rewrite, got: ${readState(f, 'shfmt.log')}`);
    assert.ok(run.stdout.includes('shfmt rewrote files in place'), `got: ${run.stdout}`);
  });

  it('stops before shfmt when shellcheck fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_SC_EXIT: '1' });
    assert.equal(run.status, 1, `the shellcheck exit code must propagate, got ${run.status}`);
    assert.equal(readState(f, 'shfmt.log'), '', 'shfmt must not run after a shellcheck failure');
    assert.ok(!run.stdout.includes('shellcheck OK'), 'the OK line must not print after a failure');
  });

  it('propagates a shfmt diff as a failure', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_SHFMT_EXIT: '1' });
    assert.equal(run.status, 1, `a formatting diff must fail the lint, got ${run.status}`);
    assert.ok(run.stdout.includes('shellcheck OK (1 file(s))'), `got: ${run.stdout}`);
    assert.ok(!run.stdout.includes('shfmt OK'), 'the shfmt OK line must not print on a diff');
  });
});
