/**
 * Integration tests for the DNS regression mise task (.mise/tasks/test-dns.ts).
 *
 * Drives the real task via `node .mise/tasks/test-dns.ts` against a fake
 * `podman` binary placed first on PATH, so no podman daemon, network or
 * worker image is involved. The fake podman logs its argv and its exit
 * codes are controlled by env vars. The real network probe stays manual
 * (`mise run test-dns`).
 *
 * Category: integration — real subprocess (node task), faked podman.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dns-regression-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'podman'),
    [
      '#!/bin/sh',
      'echo "$@" >> "$FAKE_STATE/podman.log"',
      'if [ "$1" = "image" ]; then exit "$FAKE_IMAGE_EXIT"; fi',
      'if [ "$1" = "info" ]; then echo netavark; exit 0; fi',
      'if [ "$1" = "network" ]; then exit 0; fi',
      'if [ "$1" = "ps" ]; then if [ "$FAKE_VPN_RUNNING" = "1" ]; then echo summarize-yt_vpn_1; fi; exit 0; fi',
      'if [ "$1" = "run" ]; then',
      '  for a in "$@"; do if [ "$a" = "sleep" ]; then exit 0; fi; done',
      '  exit "$FAKE_PROBE_EXIT"',
      'fi',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('node', [path.join(ROOT, '.mise', 'tasks', 'test-dns.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      FAKE_IMAGE_EXIT: '0',
      FAKE_PROBE_EXIT: '0',
      FAKE_VPN_RUNNING: '0',
      MISE_METRICS: '0',
      METRICS_FILE: path.join(f.state, 'metrics.jsonl'),
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function podmanLog(f: Fixture): string {
  try {
    return fs.readFileSync(path.join(f.state, 'podman.log'), 'utf8');
  } catch {
    return '';
  }
}

describe('test-dns task — missing image', () => {
  it('exits 2 with the build hint and never creates a network', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_IMAGE_EXIT: '1' });
    assert.equal(run.status, 2, `exit code must be 2, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(
      run.stderr.includes('FAIL: worker image localhost/summarize-yt_worker:latest missing — run: mise run build'),
      `stderr must name the missing image, got: ${run.stderr}`,
    );
    assert.ok(!podmanLog(f).includes('network create'), 'no network may be created when the image is missing');
  });
});

describe('test-dns task — phase verdicts (fake podman)', () => {
  it('passes Phase B and skips Phase C when the stack is down', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('Phase B: all checks passed'), 'Phase B must pass against the fake podman');
    assert.ok(run.stdout.includes('Phase C: skipped'), 'Phase C must be skipped with no vpn container');
    assert.ok(
      run.stdout.includes('DNS regression: PASS — bridge DNS, peer resolution and isolation all hold'),
      'the final verdict must be PASS',
    );
  });

  it('fails with the phase count when the probe fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_PROBE_EXIT: '1' });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stderr.includes('Phase B: FAILED (see FAIL lines above)'), 'Phase B failure must be named on stderr');
    assert.ok(
      run.stderr.includes('DNS regression: FAIL (1 phase(s) failing) — do not drop network_mode: host until fixed'),
      'the final verdict must count the failing phase',
    );
  });

  it('runs Phase C on the compose network when the real vpn is up', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_VPN_RUNNING: '1' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('Phase C: all checks passed'), 'Phase C must pass against the fake podman');
    const log = podmanLog(f);
    assert.ok(log.includes('summarize-yt_default'), `Phase C must use the compose network, log: ${log}`);
    assert.ok(log.includes('probe vpn vpn'), `Phase C must probe via the vpn name, log: ${log}`);
  });

  it('runs the in-container probe with node on this file mounted read-only', () => {
    const f = makeFixture();
    runTask(f);
    const log = podmanLog(f);
    assert.ok(
      log.includes('node /probe/dns-regression.ts probe dns-peer'),
      `probe must run in probe mode, log: ${log}`,
    );
    assert.ok(
      log.includes('scripts/dns-regression.ts:/probe/dns-regression.ts:ro'),
      `probe file must be mounted ro, log: ${log}`,
    );
    assert.ok(!log.includes('python3'), `the Python probe must be gone, log: ${log}`);
    assert.ok(log.includes('sleep 300'), `the peer must sleep, log: ${log}`);
    assert.ok(log.includes('network rm summarize-dns-regression'), `cleanup must remove the network, log: ${log}`);
  });
});
