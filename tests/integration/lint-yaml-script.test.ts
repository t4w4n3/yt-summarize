/**
 * Integration tests for the lint-yaml mise task (.mise/tasks/lint-yaml.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT with fake `git` and `yamllint` binaries. The real
 * yamllint run stays manual (`mise run lint-yaml`).
 *
 * Category: integration — real subprocess (node task), faked git/yamllint.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-yaml-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.yaml'), 'a: 1\n');
  fs.writeFileSync(path.join(root, 'compose.yaml'), 'services: {}\n');
  fs.writeFileSync(path.join(state, 'git-files.txt'), 'a.yaml\ncompose.yaml\n');
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('git', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/git.log"', 'cat "$FAKE_STATE/git-files.txt"']);
  writeFake('yamllint', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/yamllint.log"', 'exit $FAKE_LINT_EXIT']);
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint-yaml.ts')], {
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

describe('lint-yaml task', () => {
  it('lints every tracked YAML file except compose files, in strict mode', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('yaml lint OK (1 file(s))'), `got: ${run.stdout}`);
    const log = readState(f, 'yamllint.log');
    assert.ok(log.includes('-s a.yaml'), `yamllint must run strict over a.yaml, got: ${log}`);
    assert.ok(!log.includes('compose.yaml'), `compose files belong to lint-compose, got: ${log}`);
  });

  it('is a no-op when no YAML files are found', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(f.state, 'git-files.txt'), 'compose.yaml\n');
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}`);
    assert.ok(run.stdout.includes('no YAML files'), `got: ${run.stdout}`);
    assert.equal(readState(f, 'yamllint.log'), '', 'yamllint must not run with zero files');
  });

  it('propagates a yamllint failure without printing OK', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_LINT_EXIT: '1' });
    assert.equal(run.status, 1, `the yamllint exit code must propagate, got ${run.status}`);
    assert.ok(!run.stdout.includes('yaml lint OK'), 'the OK line must not print after a failure');
  });
});
