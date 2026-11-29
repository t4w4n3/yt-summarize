/**
 * Integration tests for the build mise task (.mise/tasks/build.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and fake `git`/`podman-compose` binaries. The real
 * build stays manual (`mise run build`).
 *
 * Category: integration — real subprocess (node task), faked git + compose.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'build-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'echo "git $@" >> "$FAKE_STATE/calls.log"',
      'if [ "$1" = "rev-parse" ]; then echo "abc123"; exit 0; fi',
      'if [ "$1" = "status" ]; then exit 0; fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, 'podman-compose'),
    [
      '#!/bin/sh',
      'echo "podman-compose $@" >> "$FAKE_STATE/calls.log"',
      'echo "BUILD-OUTPUT"',
      'exit $FAKE_BUILD_EXIT',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, root, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'build.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_BUILD_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('build task', () => {
  it('builds with the HEAD sha as CACHE_BUST and shows its output', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('BUILD-OUTPUT'), `compose output must be inherited, got: ${run.stdout}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(
      log.includes('podman-compose build --build-arg CACHE_BUST=abc123\n'),
      `compose must build with CACHE_BUST=abc123, got: ${log}`,
    );
  });

  it('propagates the compose build exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_BUILD_EXIT: '2' });
    assert.equal(run.status, 2, `the compose exit code must propagate, got ${run.status}`);
    assert.ok(run.stdout.includes('BUILD-OUTPUT'), `output must still be shown, got: ${run.stdout}`);
  });
});
