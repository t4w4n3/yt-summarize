/**
 * Integration tests for the security mise task (.mise/tasks/security.ts).
 *
 * Drives the real task via the real node binary with fake pnpm/trivy/
 * gitleaks binaries. The real scanners stay manual (`mise run security`).
 *
 * Category: integration — real subprocess (node task), faked scanners.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'security-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('pnpm', ['#!/bin/sh', 'echo "pnpm $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_PNPM_EXIT']);
  writeFake('trivy', ['#!/bin/sh', 'echo "trivy $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_TRIVY_EXIT']);
  writeFake('gitleaks', ['#!/bin/sh', 'echo "gitleaks $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_GITLEAKS_EXIT']);
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'security.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_PNPM_EXIT: '0',
      FAKE_TRIVY_EXIT: '0',
      FAKE_GITLEAKS_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('security task', () => {
  it('runs all four scanners and passes when they all succeed', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('all security checks passed'), `got: ${run.stdout}`);
    const calls = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(calls.includes('pnpm audit --audit-level=low'), `pnpm audit must run, got: ${calls}`);
    assert.ok(calls.includes('trivy fs --scanners vuln,misconfig,secret'), `trivy must run, got: ${calls}`);
    assert.ok(calls.includes('--ignore-unfixed'), 'trivy must keep --ignore-unfixed');
    assert.ok(calls.includes('gitleaks dir --no-banner'), `gitleaks dir must run, got: ${calls}`);
    assert.ok(calls.includes('gitleaks git --no-banner'), `gitleaks git must run, got: ${calls}`);
  });

  it('runs every scanner even after a failure and exits 1', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_TRIVY_EXIT: '1' });
    assert.equal(run.status, 1, `a failing scanner must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('security FAILED (see output above)'), `got: ${run.stderr}`);
    const calls = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(calls.includes('gitleaks git'), 'gitleaks must still run after a trivy failure');
  });
});
