/**
 * Integration tests for the coverage mise task (.mise/tasks/coverage.ts).
 *
 * Drives the real task via the real node binary with a fake pnpm binary.
 * The real coverage run stays manual (`mise run coverage`).
 *
 * Category: integration — real subprocess (node task), faked pnpm.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'pnpm'),
    ['#!/bin/sh', 'echo "pnpm $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_PNPM_EXIT', ''].join('\n'),
    {
      mode: 0o755,
    },
  );
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  args: string[],
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'coverage.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_PNPM_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('coverage task', () => {
  it('forwards -m to pnpm run coverage and propagates the exit code', () => {
    const f = makeFixture();
    const run = runTask(f, ['-m', '80']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.equal(fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8'), 'pnpm run coverage -m 80\n');
  });

  it('propagates a failing coverage gate', () => {
    const f = makeFixture();
    const run = runTask(f, ['-m', '99'], { FAKE_PNPM_EXIT: '1' });
    assert.equal(run.status, 1, `a failing coverage gate must exit 1, got ${run.status}`);
  });
});
