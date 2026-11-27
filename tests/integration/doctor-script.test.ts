/**
 * Integration tests for the doctor mise task (.mise/tasks/doctor.ts).
 *
 * Drives the real task via the real node binary against fake
 * mise/node/pnpm/podman/podman-compose/gpg binaries on a closed PATH
 * (fakeBin:/usr/bin:/bin), a temporary HOME and a temporary project root,
 * so no real toolchain, GPG keyring or podman daemon is involved.
 * The real host checks stay manual (`mise run doctor`).
 *
 * Category: integration — real subprocess (node task), faked external tools.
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
  home: string;
  project: string;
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

function writeFakeBin(bin: string, name: string, body: string): void {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function makeFixture(): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const home = path.join(fixtureRoot, 'home');
  const project = path.join(fixtureRoot, 'project');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(home, '.secrets'), { recursive: true });
  fs.mkdirSync(path.join(home, '.local', 'mullvad-poc'), { recursive: true });
  fs.mkdirSync(path.join(project, 'node_modules'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(home, '.secrets', 'openrouter.gpg'), 'ciphertext');
  fs.writeFileSync(path.join(home, '.local', 'mullvad-poc', 'wg0.conf'), 'conf');
  fs.writeFileSync(path.join(project, '.env'), 'x=1\n');
  writeFakeBin(bin, 'mise', 'echo "2026.10.19 linux-amd64"');
  writeFakeBin(bin, 'node', 'echo "$FAKE_NODE_VERSION"');
  writeFakeBin(bin, 'pnpm', 'echo "10.0.0"');
  writeFakeBin(bin, 'podman-compose', 'echo "podman-compose version $FAKE_PC_VERSION"');
  writeFakeBin(bin, 'gpg', 'exit "$FAKE_GPG_EXIT"');
  writeFakeBin(
    bin,
    'podman',
    [
      'echo "$@" >> "$FAKE_STATE/podman.log"',
      'if [ "$1" = "--version" ]; then echo "podman version 5.4.2"; exit 0; fi',
      'if [ "$1" = "secret" ] && [ "$2" = "exists" ]; then exit "$FAKE_SECRET_EXIT"; fi',
      'if [ "$1" = "secret" ] && [ "$2" = "inspect" ]; then exit "$FAKE_SECRET_INSPECT_EXIT"; fi',
      'exit 0',
    ].join('\n'),
  );
  return { bin, home, project, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'doctor.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: f.home,
      MISE_PROJECT_ROOT: f.project,
      PATH: `${f.bin}:/usr/bin:/bin`,
      FAKE_STATE: f.state,
      FAKE_NODE_VERSION: 'v26.13.1',
      FAKE_PC_VERSION: '1.5.0',
      FAKE_GPG_EXIT: '0',
      FAKE_SECRET_EXIT: '0',
      FAKE_SECRET_INSPECT_EXIT: '0',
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

describe('doctor task — healthy host', () => {
  it('passes every check and prints the six sections plus the verdict', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(
      run.status,
      0,
      `exit code must be 0, got ${run.status}; stdout:\n${run.stdout}\nstderr: ${run.stderr}`,
    );
    assert.ok(run.stdout.includes('mise:\n'), 'mise section must be printed');
    assert.ok(run.stdout.includes('  ok:   mise 2026.10.19'), 'mise version must be the first token');
    assert.ok(run.stdout.includes('  ok:   node v26.13.1 (>= 26 required)'), 'node version must be reported');
    assert.ok(run.stdout.includes('  ok:   pnpm 10.0.0'), 'pnpm version must be reported');
    assert.ok(run.stdout.includes('  ok:   podman version 5.4.2'), 'podman version must be reported');
    assert.ok(
      run.stdout.includes('  ok:   podman-compose 1.5.0 (>= 1.5 required, CMD healthcheck as JSON)'),
      'podman-compose version must be reported',
    );
    assert.ok(run.stdout.includes('  ok:   .env present'), '.env must be reported present');
    assert.ok(run.stdout.includes('  ok:   node_modules present'), 'node_modules must be reported present');
    assert.ok(
      run.stdout.includes(`${f.home}/.local/mullvad-poc/wg0.conf present`),
      'wg0.conf must be reported under the fake HOME',
    );
    assert.ok(
      run.stdout.includes(`${f.home}/.secrets/openrouter.gpg decrypts with the host keyring`),
      'GPG decrypt must be reported',
    );
    assert.ok(
      run.stdout.includes("  ok:   podman secret 'openrouter_key' exists"),
      'the synced secret must be reported',
    );
    assert.ok(run.stdout.includes('All checks passed. Next: mise run up'), 'the pass verdict must be printed');
  });
});

describe('doctor task — fatal misses', () => {
  it('fails when mise is not on PATH', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.bin, 'mise'));
    const run = runTask(f);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(
      run.stdout.includes('  WARN: mise not on PATH (install from https://mise.jdx.dev)'),
      'the mise warning must be printed',
    );
    assert.ok(run.stderr.includes('Some checks failed'), 'the fail verdict must go to stderr');
  });

  it('fails when node is older than 26', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_VERSION: 'v25.9.0' });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(
      run.stdout.includes('  WARN: node >= 26 required, got v25.9.0'),
      'the node warning must name the version',
    );
  });

  it('fails when podman-compose is older than 1.5.0', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_PC_VERSION: '1.0.0' });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(run.stdout.includes('podman-compose 1.0.0 (< 1.5 required'), 'the compose warning must name the version');
  });
});

describe('doctor task — warn-only misses stay green', () => {
  it('passes with .env/node_modules/secrets missing (warnings only)', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.project, '.env'));
    fs.rmSync(path.join(f.project, 'node_modules'), { recursive: true });
    fs.rmSync(path.join(f.home, '.secrets', 'openrouter.gpg'));
    const run = runTask(f, { FAKE_SECRET_EXIT: '1' });
    assert.equal(run.status, 0, `exit code must stay 0, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(run.stdout.includes('  WARN: .env missing'), '.env warning must be printed');
    assert.ok(run.stdout.includes('  WARN: node_modules missing'), 'node_modules warning must be printed');
    assert.ok(
      run.stdout.includes('openrouter.gpg missing — paid stages will fail'),
      'GPG missing warning must be printed',
    );
    assert.ok(run.stdout.includes("podman secret 'openrouter_key' missing"), 'secret missing warning must be printed');
    assert.ok(run.stdout.includes('All checks passed'), 'the pass verdict must still be printed');
  });

  it('passes when the GPG file does not decrypt (warning only)', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_GPG_EXIT: '2' });
    assert.equal(run.status, 0, `exit code must stay 0, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(run.stdout.includes('present but does not decrypt'), 'the decrypt warning must be printed');
  });

  it('passes when the podman secret cannot be inspected (warning only)', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_SECRET_INSPECT_EXIT: '1' });
    assert.equal(run.status, 0, `exit code must stay 0, got ${run.status}; stdout:\n${run.stdout}`);
    assert.ok(run.stdout.includes('exists but cannot be inspected'), 'the inspect warning must be printed');
  });

  it('queries the podman secret by name', () => {
    const f = makeFixture();
    runTask(f);
    const log = podmanLog(f);
    assert.ok(log.includes('secret exists openrouter_key'), `the secret must be checked by name, log: ${log}`);
    assert.ok(log.includes('secret inspect openrouter_key'), `the secret must be inspected by name, log: ${log}`);
  });
});
