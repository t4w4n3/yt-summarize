/**
 * Integration tests for the lint-md mise task (.mise/tasks/lint-md.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT with fake `git` and `pnpm` binaries. The real
 * markdownlint run stays manual (`mise run lint-md`).
 *
 * Category: integration — real subprocess (node task), faked git/pnpm.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-md-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '# Title\n');
  fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# Guide\n');
  fs.writeFileSync(path.join(state, 'git-files.txt'), 'README.md\ndocs/guide.md\n');
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('git', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/git.log"', 'cat "$FAKE_STATE/git-files.txt"']);
  writeFake('pnpm', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/pnpm.log"', 'exit $FAKE_LINT_EXIT']);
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
    FAKE_LINT_EXIT: '0',
    usage_changed: '',
    usage_files: '',
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint-md.ts')], {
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

describe('lint-md task', () => {
  it('lints every tracked Markdown file with the repo config', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('markdown lint OK (2 file(s))'), `got: ${run.stdout}`);
    const log = readState(f, 'pnpm.log');
    assert.ok(
      log.includes('exec markdownlint --config .markdownlint.yaml README.md docs/guide.md'),
      `pnpm must exec markdownlint with the config, got: ${log}`,
    );
  });

  it('is a no-op when no Markdown files are found', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(f.state, 'git-files.txt'), '');
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}`);
    assert.ok(run.stdout.includes('no Markdown files'), `got: ${run.stdout}`);
    assert.equal(readState(f, 'pnpm.log'), '', 'markdownlint must not run with zero files');
  });

  it('propagates a markdownlint failure without printing OK', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_LINT_EXIT: '1' });
    assert.equal(run.status, 1, `the markdownlint exit code must propagate, got ${run.status}`);
    assert.ok(!run.stdout.includes('markdown lint OK'), 'the OK line must not print after a failure');
  });
});
