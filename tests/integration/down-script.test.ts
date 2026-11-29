/**
 * Integration tests for the down mise task (.mise/tasks/down.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `podman-compose` binary. The real down
 * stays manual (`mise run down`).
 *
 * Category: integration — real subprocess (node task), faked podman-compose.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'down-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'podman-compose'),
    [
      '#!/bin/sh',
      'echo "podman-compose $@" >> "$FAKE_STATE/calls.log"',
      'echo "Error: no container with name or ID abc found: no such container"',
      'echo "DOWN-OUTPUT"',
      'if [ "$FAKE_DOWN_MODE" = "real" ]; then echo "Error: something broke"; fi',
      'exit $FAKE_DOWN_EXIT',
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'down.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_DOWN_EXIT: '0',
      FAKE_DOWN_MODE: 'benign',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('down task', () => {
  it('runs podman-compose down, filters the benign line and exits 0', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('DOWN-OUTPUT'), `the info line must be printed, got: ${run.stdout}`);
    assert.ok(!run.stdout.includes('no such container'), `the benign line must be filtered, got: ${run.stdout}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(log, 'podman-compose down\n', `podman-compose must be called with exactly "down", got: ${log}`);
  });

  it('treats a benign-only failure as success', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_DOWN_EXIT: '1' });
    assert.equal(run.status, 0, `a benign-only failure must exit 0, got ${run.status}`);
  });

  it('propagates a real compose failure', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_DOWN_EXIT: '2', FAKE_DOWN_MODE: 'real' });
    assert.equal(run.status, 2, `a real failure must propagate, got ${run.status}`);
    assert.ok(run.stdout.includes('Error: something broke'), `the real error must be printed, got: ${run.stdout}`);
  });
});
