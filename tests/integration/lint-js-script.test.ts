/**
 * Integration tests for the lint-js mise task (.mise/tasks/lint-js.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT with fake `git` and `biome` binaries. The real
 * biome run stays manual (`mise run lint-js`).
 *
 * Category: integration — real subprocess (node task), faked git/biome.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-js-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export {};\n');
  fs.writeFileSync(path.join(root, 'src', 'b.yaml'), 'a: 1\n');
  fs.writeFileSync(path.join(state, 'git-files.txt'), 'src/a.ts\nsrc/b.yaml\n');
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('git', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/git.log"', 'cat "$FAKE_STATE/git-files.txt"']);
  writeFake('biome', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/biome.log"', 'exit $FAKE_BIOME_EXIT']);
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
    FAKE_BIOME_EXIT: '0',
    usage_fix: '',
    usage_changed: '',
    usage_files: '',
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint-js.ts')], {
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

describe('lint-js task', () => {
  it('checks the whole repo by default (biome with "." targets, git untouched)', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(
      readState(f, 'biome.log').includes('check --error-on-warnings .'),
      `biome must check the repo root, got: ${readState(f, 'biome.log')}`,
    );
    assert.equal(readState(f, 'git.log'), '', 'git must not run without --changed or explicit files');
  });

  it('checks only the changed JS files with --changed (--fix forwards --write)', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_changed: 'true', usage_fix: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const log = readState(f, 'biome.log');
    assert.ok(log.includes('check --error-on-warnings --write src/a.ts'), `got: ${log}`);
    assert.ok(!log.includes('b.yaml'), `non-JS files must not be linted, got: ${log}`);
    assert.ok(readState(f, 'git.log').includes('diff --name-only HEAD'), 'git must list the changed files');
  });

  it('checks explicit files verbatim when given', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_files: 'src/a.ts' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(
      readState(f, 'biome.log').includes('check --error-on-warnings src/a.ts'),
      `got: ${readState(f, 'biome.log')}`,
    );
    assert.equal(readState(f, 'git.log'), '', 'git must not run with explicit files');
  });

  it('is a no-op when --changed finds no JS files', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(f.state, 'git-files.txt'), 'src/b.yaml\n');
    const run = runTask(f, { usage_changed: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}`);
    assert.ok(run.stdout.includes('no JS/TS/JSON files'), `got: ${run.stdout}`);
    assert.equal(readState(f, 'biome.log'), '', 'biome must not run with zero targets');
  });

  it('propagates the biome exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_BIOME_EXIT: '1' });
    assert.equal(run.status, 1, `the biome exit code must propagate, got ${run.status}`);
  });
});
