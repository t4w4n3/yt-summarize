/**
 * Integration tests for the lint-compose mise task
 * (.mise/tasks/lint-compose.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT with fake `git` and `podman-compose` binaries. The
 * real compose validation stays manual (`mise run lint-compose`).
 *
 * Category: integration — real subprocess (node task), faked git/podman-compose.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-compose-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'e2e'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'compose.yaml'), 'services: {}\n');
  fs.writeFileSync(path.join(root, 'e2e', 'compose.e2e.yaml'), 'services: {}\n');
  fs.writeFileSync(path.join(root, 'plain.yaml'), 'a: 1\n');
  fs.writeFileSync(path.join(state, 'git-files.txt'), 'compose.yaml\ne2e/compose.e2e.yaml\nplain.yaml\n');
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('git', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/git.log"', 'cat "$FAKE_STATE/git-files.txt"']);
  writeFake('podman-compose', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/compose.log"', 'exit $FAKE_LINT_EXIT']);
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint-compose.ts')], {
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

describe('lint-compose task', () => {
  it('validates every tracked *compose* file with absolute paths', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('validating compose.yaml:'), `got: ${run.stdout}`);
    assert.ok(run.stdout.includes('compose lint OK (2 file(s))'), `got: ${run.stdout}`);
    const log = readState(f, 'compose.log');
    assert.ok(log.includes(`-f ${path.join(f.root, 'compose.yaml')} config`), `got: ${log}`);
    assert.ok(log.includes(`-f ${path.join(f.root, 'e2e', 'compose.e2e.yaml')} config`), `got: ${log}`);
    assert.ok(log.includes('--in-pod 1'), 'podman-compose must run in-pod, got: ' + log);
    assert.ok(!log.includes('plain.yaml'), 'non-compose YAML must not be validated, got: ' + log);
  });

  it('keeps an explicit absolute path absolute (no double root)', () => {
    const f = makeFixture();
    const abs = path.join(f.root, 'compose.yaml');
    const run = runTask(f, { usage_files: abs });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const log = readState(f, 'compose.log');
    assert.ok(log.includes(`-f ${abs} config`), `the absolute path must pass through unchanged, got: ${log}`);
    assert.ok(!log.includes(`${f.root}${abs}`), 'the root must not be prepended to an absolute path, got: ' + log);
  });

  it('is a no-op when no compose files are found', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(f.state, 'git-files.txt'), 'plain.yaml\n');
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}`);
    assert.ok(run.stdout.includes('no compose files'), `got: ${run.stdout}`);
    assert.equal(readState(f, 'compose.log'), '', 'podman-compose must not run with zero files');
  });

  it('stops at the first failing file and propagates its exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_LINT_EXIT: '1' });
    assert.equal(run.status, 1, `the config exit code must propagate, got ${run.status}`);
    const lines = readState(f, 'compose.log').trim().split('\n');
    assert.equal(lines.length, 1, `only the first file may be validated, got: ${lines.join(' | ')}`);
    assert.ok(!run.stdout.includes('compose lint OK'), 'the OK line must not print after a failure');
  });
});
