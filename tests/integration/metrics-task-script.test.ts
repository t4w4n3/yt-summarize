/**
 * Integration tests for the metrics mise task (.mise/tasks/metrics.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `node` binary for the report subprocess.
 * The real report stays manual (`mise run metrics`).
 *
 * Category: integration — real subprocess (node task), faked node for the
 * metrics-report child.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'node'),
    [
      '#!/bin/sh',
      'echo "node $@" >> "$FAKE_STATE/calls.log"',
      'echo "METRICS-OUTPUT"',
      'exit $FAKE_NODE_EXIT',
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'metrics.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      FAKE_NODE_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('metrics task', () => {
  it('runs the report with no args and shows its output', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('METRICS-OUTPUT'), `report output must be inherited, got: ${run.stdout}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(log, 'node scripts/metrics-report.ts\n', `the report must run with no extra arg, got: ${log}`);
  });

  it('forwards the usage flags to the report', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_since: '30d', usage_json: 'true', usage_unused: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    const log = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.equal(
      log,
      'node scripts/metrics-report.ts --since 30d --json --unused\n',
      `the report must receive --since 30d --json --unused, got: ${log}`,
    );
  });

  it('propagates the report exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_EXIT: '2' });
    assert.equal(run.status, 2, `the report exit code must propagate, got ${run.status}`);
    assert.ok(run.stdout.includes('METRICS-OUTPUT'), `output must still be shown, got: ${run.stdout}`);
  });
});
