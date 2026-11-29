/**
 * Integration tests for the logs mise task (.mise/tasks/logs.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `podman-compose` binary. The real log
 * follow stays manual (`mise run logs`).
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-task-'));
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
      'echo "LOGS-OUTPUT"',
      'exit $FAKE_LOGS_EXIT',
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'logs.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_LOGS_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('logs task', () => {
  it('follows the default services app and worker', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('LOGS-OUTPUT'), `podman-compose output must be inherited, got: ${run.stdout}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(
      log,
      'podman-compose logs -f app worker\n',
      `podman-compose must be called with exactly "logs -f app worker", got: ${log}`,
    );
  });

  it('follows the service named by usage_service', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_service: 'vpn' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(log, 'podman-compose logs -f vpn\n', `podman-compose must follow only "vpn", got: ${log}`);
  });

  it('propagates the podman-compose exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_LOGS_EXIT: '2' });
    assert.equal(run.status, 2, `the podman-compose exit code must propagate, got ${run.status}`);
    assert.ok(run.stdout.includes('LOGS-OUTPUT'), `output must still be shown, got: ${run.stdout}`);
  });
});
