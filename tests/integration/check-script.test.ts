/**
 * Integration tests for the check mise task (.mise/tasks/check.ts).
 *
 * Under the unified architecture mise owns the gate graph: check declares
 * only `depends=["doctor", "lint", "test", "security", "security-images"]` (never `sources`),
 * mise runs those in parallel (jobs=8) and caches each leaf by content hash.
 * The task binary itself is the success summary — failure propagation and
 * "see every failure" reporting belong to the mise scheduler
 * (`mise run -c check`), not to a sequential spawner.
 *
 * Drives the real task via the real node binary with a fake mise binary
 * (to prove the aggregator never spawns subtasks itself). The real gate
 * stays manual (`mise run check`).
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
    ['#!/bin/sh', 'echo "mise $@" >> "$FAKE_STATE/calls.log"', 'exit 0', ''].join('\n'),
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
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readTaskSource(): string {
  return fs.readFileSync(path.join(ROOT, '.mise', 'tasks', 'check.ts'), 'utf8');
}

describe('check task', () => {
  it('declares doctor, lint, test, security and security-images in depends order, never sources', () => {
    const source = readTaskSource();
    assert.ok(
      source.includes('depends=["doctor", "lint", "test", "security", "security-images"]'),
      `expected the depends aggregator declaration, got:\n${source}`,
    );
    assert.ok(!source.includes('sources='), 'an aggregator must never declare sources');
  });

  it('delegates to mise and passes without spawning subtasks', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(
      run.stdout.includes('all checks passed (doctor, lint, test, security, security-images)'),
      `got: ${run.stdout}`,
    );
    assert.ok(!fs.existsSync(path.join(f.state, 'calls.log')), 'the aggregator must not spawn subtasks itself');
  });
});
