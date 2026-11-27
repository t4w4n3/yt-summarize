/**
 * Integration tests for the up mise task (.mise/tasks/up.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT (.env + scripts/sync-secrets.ts) and fake
 * podman/podman-compose/git/node binaries in PATH. The real build stays
 * manual (`mise run up`).
 *
 * Category: integration — real subprocess (node task), faked podman.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');
const HEAD = 'abc123def456';

interface Fixture {
  bin: string;
  root: string;
  state: string;
  mounts: Record<string, string>;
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'up-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  const mounts: Record<string, string> = {};
  for (const vol of ['summarize-yt_jobs-data', 'summarize-yt_artifacts']) {
    const mount = path.join(state, `mount-${vol}`);
    fs.mkdirSync(mount, { recursive: true });
    mounts[vol] = mount;
  }
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'sync-secrets.ts'), '// dummy — faked node runs it\n');
  fs.writeFileSync(path.join(root, '.env'), 'PORT=9090\nRATE_LIMIT_MAX=42\n');

  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('node', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/node.log"', 'exit $FAKE_NODE_EXIT']);
  writeFake('podman', [
    '#!/bin/sh',
    'echo "$@" >> "$FAKE_STATE/podman.log"',
    'if [ "$1" = "volume" ]; then',
    '  if [ "$FAKE_NO_MOUNT" = "1" ]; then exit 0; fi',
    '  if [ "$3" = "summarize-yt_jobs-data" ]; then echo "$FAKE_STATE/mount-summarize-yt_jobs-data"; fi',
    '  if [ "$3" = "summarize-yt_artifacts" ]; then echo "$FAKE_STATE/mount-summarize-yt_artifacts"; fi',
    '  exit 0',
    'fi',
    'exit 0',
  ]);
  writeFake('podman-compose', [
    '#!/bin/sh',
    'echo "$@" >> "$FAKE_STATE/compose.log"',
    'echo "PORT=$PORT RATE_LIMIT_MAX=$RATE_LIMIT_MAX" >> "$FAKE_STATE/compose.log"',
    'if [ "$1" = "up" ]; then echo "[+] up 3/3"',
    '  if [ "$FAKE_COMPOSE_BENIGN_FAIL" = "1" ]; then',
    '    echo "Error: no container with name or ID summarize-yt-app-1 found: no such container" >&2',
    '    exit 1',
    '  fi',
    '  echo "Error: no container with name or ID summarize-yt-app-1 found: no such container" >&2',
    '  echo "Container summarize-yt-app-1  Started"',
    '  if [ "$FAKE_COMPOSE_FAIL" = "1" ]; then echo "Error: build failed" >&2; exit 3; fi',
    '  exit 0',
    'fi',
    'if [ "$1" = "ps" ]; then echo "summarize-yt_app_1  Up 2 minutes"; exit $FAKE_PS_EXIT; fi',
    'exit 0',
  ]);
  writeFake('git', [
    '#!/bin/sh',
    'echo "$@" >> "$FAKE_STATE/git.log"',
    `if [ "$1" = "rev-parse" ]; then echo "${HEAD}"; exit 0; fi`,
    'if [ "$1" = "status" ]; then if [ "$FAKE_DIRTY" = "1" ]; then echo " M compose.yaml"; fi; exit 0; fi',
    'exit 0',
  ]);
  return { bin, root, state, mounts };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'up.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_NODE_EXIT: '0',
      FAKE_PS_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readLog(f: Fixture, name: string): string {
  const file = path.join(f.state, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('up task — happy path', () => {
  it('syncs secrets, chowns volumes, builds with CACHE_BUST=HEAD and reports the .env port', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('[+] up 3/3'), `compose output must be printed, got: ${run.stdout}`);
    assert.ok(
      run.stdout.includes('Container summarize-yt-app-1  Started'),
      'the real compose output must survive the filter',
    );
    assert.ok(!run.stdout.includes('no such container'), `benign noise must be filtered, got: ${run.stdout}`);
    assert.ok(run.stdout.includes('Stack started: http://localhost:9090'), 'the report must use the .env PORT');
    assert.ok(run.stdout.includes('summarize-yt_app_1  Up 2 minutes'), 'ps output must be printed last');

    const composeLog = readLog(f, 'compose.log');
    assert.ok(
      composeLog.includes(`up -d --build --build-arg CACHE_BUST=${HEAD} --force-recreate --remove-orphans`),
      `compose must get CACHE_BUST=HEAD on a clean tree, got: ${composeLog}`,
    );
    assert.ok(composeLog.includes('PORT=9090 RATE_LIMIT_MAX=42'), `.env values must reach compose, got: ${composeLog}`);
    assert.ok(readLog(f, 'node.log').includes('sync-secrets.ts'), 'sync-secrets must run via node');
    const podmanLog = readLog(f, 'podman.log');
    assert.ok(podmanLog.includes('volume inspect summarize-yt_jobs-data'), 'jobs volume must be inspected');
    assert.ok(podmanLog.includes('volume inspect summarize-yt_artifacts'), 'artifacts volume must be inspected');
    assert.ok(
      podmanLog.includes(`unshare chown -R 1000:1000 ${f.mounts['summarize-yt_jobs-data']}`),
      'jobs mountpoint must be chowned',
    );
    assert.ok(
      podmanLog.includes(`unshare chown -R 1000:1000 ${f.mounts['summarize-yt_artifacts']}`),
      'artifacts mountpoint must be chowned',
    );
    assert.ok(podmanLog.includes('unshare chmod 777'), 'mountpoints must be chmodded');
  });

  it('suffixes CACHE_BUST with the dirty hash on a dirty tree', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_DIRTY: '1' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const digest = createHash('sha256').update(' M compose.yaml\n').digest('hex').slice(0, 8);
    assert.ok(
      readLog(f, 'compose.log').includes(`CACHE_BUST=${HEAD}-dirty-${digest}`),
      `CACHE_BUST must carry the dirty digest, got: ${readLog(f, 'compose.log')}`,
    );
  });

  it('defaults to port 8080 without .env', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.root, '.env'));
    const run = runTask(f, { PORT: '' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('Stack started: http://localhost:8080'), 'the default port must be 8080');
  });
});

describe('up task — failures and tolerance', () => {
  it('propagates a real compose failure and skips ps', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_COMPOSE_FAIL: '1' });
    assert.equal(run.status, 3, `the compose exit code must propagate, got ${run.status}`);
    assert.ok(run.stdout.includes('Error: build failed'), 'the real error must be printed');
    assert.ok(!run.stdout.includes('Stack started'), 'no stack report after a real failure');
    assert.ok(!run.stdout.includes('Up 2 minutes'), 'ps must not run after a real failure');
  });

  it('tolerates a compose failure carrying only benign noise', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_COMPOSE_BENIGN_FAIL: '1' });
    assert.equal(run.status, 0, `benign-only failure must be tolerated, got ${run.status}`);
    assert.ok(run.stdout.includes('Stack started: http://localhost:9090'), 'the stack report must still print');
    assert.ok(!run.stdout.includes('no such container'), 'the benign line must be filtered');
  });

  it('warns but continues when sync-secrets fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_EXIT: '1' });
    assert.equal(run.status, 0, `a secrets failure must not fail up, got ${run.status}`);
    assert.ok(
      run.stderr.includes('WARNING: sync-secrets failed; worker may lack credentials'),
      `the warning must go to stderr, got: ${run.stderr}`,
    );
    assert.ok(run.stdout.includes('Stack started'), 'the stack must still start');
  });

  it('skips sync-secrets and the chown when the script/mountpoints are absent', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.root, 'scripts', 'sync-secrets.ts'));
    const run = runTask(f, { FAKE_NO_MOUNT: '1' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.equal(readLog(f, 'node.log'), '', 'sync-secrets must not run when absent');
    assert.ok(!readLog(f, 'podman.log').includes('unshare'), 'no chown without mountpoints');
  });
});
