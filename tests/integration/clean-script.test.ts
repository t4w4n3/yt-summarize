/**
 * Integration tests for the clean mise task (.mise/tasks/clean.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `podman-compose` binary, with stdin
 * piped. The real deletion stays manual (`mise run clean`).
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-task-'));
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
      'echo "CLEAN-OUTPUT"',
      'if [ "$FAKE_CLEAN_MODE" = "real" ]; then echo "Error: something broke"; fi',
      'exit $FAKE_CLEAN_EXIT',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, root, state };
}

function runTask(
  f: Fixture,
  input: string,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'clean.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    input,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_CLEAN_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('clean task', () => {
  it('runs podman-compose down -v without prompting when usage_yes is true', () => {
    const f = makeFixture();
    const run = runTask(f, '', { usage_yes: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('CLEAN-OUTPUT'), `compose output must be printed, got: ${run.stdout}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(log, 'podman-compose down -v\n', `podman-compose must be called with exactly "down -v", got: ${log}`);
  });

  it('aborts without running down -v when the answer is not "clean"', () => {
    const f = makeFixture();
    const run = runTask(f, 'nope\n');
    assert.equal(run.status, 1, `an aborted clean must exit 1, got ${run.status}`);
    assert.ok(run.stdout.includes('Aborted.'), `the abort line must print, got: ${run.stdout}`);
    assert.equal(fs.existsSync(path.join(f.state, 'calls.log')), false, 'podman-compose must never run after an abort');
  });

  it('runs down -v when the answer is "clean"', () => {
    const f = makeFixture();
    const run = runTask(f, 'clean\n');
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(log, 'podman-compose down -v\n', `podman-compose must run down -v, got: ${log}`);
  });

  it('propagates a real compose failure', () => {
    const f = makeFixture();
    const run = runTask(f, '', { usage_yes: 'true', FAKE_CLEAN_EXIT: '2', FAKE_CLEAN_MODE: 'real' });
    assert.equal(run.status, 2, `a real failure must propagate, got ${run.status}`);
  });
});
