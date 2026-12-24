/**
 * Integration tests for the security-images mise task (.mise/tasks/security-images.ts).
 *
 * Drives the real task via the real node binary with fake podman/trivy
 * binaries. The real image builds and scans stay manual
 * (`mise run security-images`).
 *
 * Category: integration — real subprocess (node task), faked builders/scanners.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'security-images-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('podman', ['#!/bin/sh', 'echo "podman $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_PODMAN_EXIT']);
  writeFake('trivy', ['#!/bin/sh', 'echo "trivy $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_TRIVY_EXIT']);
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'security-images.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      FAKE_PODMAN_EXIT: '0',
      FAKE_TRIVY_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('security-images task', () => {
  it('builds and scans all three targets and passes when they all succeed', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('all security image checks passed'), `got: ${run.stdout}`);
    const calls = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(calls.includes('podman build --target app'), `app build must run, got: ${calls}`);
    assert.ok(calls.includes('podman build --target worker'), `worker build must run, got: ${calls}`);
    assert.ok(calls.includes('podman build --target vpn'), `vpn build must run, got: ${calls}`);
    assert.ok(
      calls.includes('trivy image --scanners vuln --severity HIGH,CRITICAL'),
      `trivy image must run, got: ${calls}`,
    );
    assert.ok(calls.includes('--ignore-unfixed'), 'trivy image must keep --ignore-unfixed');
    assert.ok(calls.includes('localhost/summarize-yt-app:trivy'), `app tag must be scanned, got: ${calls}`);
    assert.ok(calls.includes('localhost/summarize-yt-worker:trivy'), `worker tag must be scanned, got: ${calls}`);
    assert.ok(calls.includes('localhost/summarize-yt-vpn:trivy'), `vpn tag must be scanned, got: ${calls}`);
  });

  it('runs every build and scan even after a failure and exits 1', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_TRIVY_EXIT: '1' });
    assert.equal(run.status, 1, `a failing scan must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('security FAILED (see output above)'), `got: ${run.stderr}`);
    const calls = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(calls.includes('localhost/summarize-yt-vpn:trivy'), 'vpn must still be scanned after a failure');
  });
});
