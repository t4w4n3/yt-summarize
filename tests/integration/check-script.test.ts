/**
 * Integration tests for the check mise task (.mise/tasks/check.ts).
 *
 * Drives the real task via the real node binary with a fake mise binary.
 * The real gate stays manual (`mise run check`).
 *
 * Category: integration — real subprocess (node task), faked mise.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');

let fixtureRoot: string | undefined;

afterEach(() => {
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function makeFixture(): { bin: string; state: string } {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'check-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'mise'),
    [
      '#!/bin/sh',
      'echo "mise $@" >> "$FAKE_STATE/calls.log"',
      'if [ "$2" = "test" ]; then exit $FAKE_TEST_EXIT; fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'check.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_TEST_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('check task', () => {
  it('runs doctor, lint, test and security in order and passes', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('all checks passed (doctor, lint, test, security)'), `got: ${run.stdout}`);
    assert.equal(
      fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8'),
      'mise run doctor\nmise run lint\nmise run test\nmise run security\n',
    );
  });

  it('keeps running after a failure and exits 1', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_TEST_EXIT: '1' });
    assert.equal(run.status, 1, `a failing step must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('check FAILED (see output above)'), `got: ${run.stderr}`);
    assert.ok(
      fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8').includes('mise run security'),
      'security must still run',
    );
  });
});
