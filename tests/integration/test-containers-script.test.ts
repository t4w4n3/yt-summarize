/**
 * Integration tests for the test-containers mise task (.mise/tasks/test-containers.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and fake `podman-compose`/`podman`/`curl`/`pnpm`
 * binaries. The real image build stays manual (`mise run test-containers`).
 *
 * Category: integration — real subprocess (node task), faked binaries.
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

function makeFixture(withCompose = true): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-containers-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  if (withCompose) {
    fs.writeFileSync(
      path.join(bin, 'podman-compose'),
      [
        '#!/bin/sh',
        'echo "podman-compose $@" >> "$FAKE_STATE/calls.log"',
        'echo "COMPOSE-OUTPUT $@"',
        'if [ "$4" = "up" ] || [ "$5" = "up" ]; then exit $FAKE_UP_EXIT; fi',
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
  }
  fs.writeFileSync(
    path.join(bin, 'podman'),
    ['#!/bin/sh', 'echo "podman $@" >> "$FAKE_STATE/calls.log"', 'exit 0', ''].join('\n'),
    {
      mode: 0o755,
    },
  );
  fs.writeFileSync(
    path.join(bin, 'curl'),
    ['#!/bin/sh', 'echo "curl $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_CURL_EXIT', ''].join('\n'),
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, 'pnpm'),
    [
      '#!/bin/sh',
      'echo "pnpm $@" >> "$FAKE_STATE/calls.log"',
      'echo "SPECS-OUTPUT E2E_PORT=$E2E_PORT E2E_WORKER_PORT=$E2E_WORKER_PORT"',
      'exit $FAKE_PNPM_EXIT',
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
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'test-containers.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_UP_EXIT: '0',
      FAKE_CURL_EXIT: '0',
      FAKE_PNPM_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readLog(f: Fixture): string {
  const file = path.join(f.state, 'calls.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('test-containers task', () => {
  it('builds, waits, runs the specs with the ports and tears down', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(
      run.stdout.includes('SPECS-OUTPUT E2E_PORT=4174 E2E_WORKER_PORT=4175'),
      `the specs must receive the default ports, got: ${run.stdout}`,
    );
    const log = readLog(f);
    assert.ok(
      log.includes(
        `podman-compose -p summarize-yt-e2e -f ${path.join(f.root, 'e2e', 'compose.e2e.yaml')} up -d --build`,
      ),
      `compose up must use the absolute file, got: ${log}`,
    );
    assert.ok(log.includes('curl -sf http://127.0.0.1:4174/'), `the app url must be probed, got: ${log}`);
    assert.ok(log.includes('curl -sf http://127.0.0.1:4175/healthz'), `the worker url must be probed, got: ${log}`);
    assert.ok(log.includes('pnpm run test:e2e:containers'), `the container specs must run, got: ${log}`);
    assert.ok(log.includes('down -v'), `the teardown must run down -v, got: ${log}`);
    assert.ok(
      fs.existsSync(path.join(f.root, 'e2e', '.tmp', 'data')),
      'the data dir must be prepared under the temp root',
    );
  });

  it('exits 1 with the doctor hint when podman-compose is missing', () => {
    const f = makeFixture(false);
    const run = runTask(f, { PATH: f.bin });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}`);
    assert.ok(run.stderr.includes('podman-compose required'), `the doctor hint must print, got: ${run.stderr}`);
    assert.ok(!readLog(f).includes('pnpm'), 'the specs must not run without podman-compose');
  });

  it('propagates a compose up failure and still tears down', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_UP_EXIT: '3' });
    assert.equal(run.status, 3, `a compose up failure must propagate, got ${run.status}`);
    assert.ok(readLog(f).includes('down -v'), `the teardown must run even when up fails, got: ${readLog(f)}`);
    assert.ok(!readLog(f).includes('pnpm'), 'the specs must not run after a failed up');
  });

  it('propagates the specs exit code and still tears down', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_PNPM_EXIT: '2' });
    assert.equal(run.status, 2, `the specs exit code must propagate, got ${run.status}`);
    assert.ok(readLog(f).includes('down -v'), `the teardown must run after the specs, got: ${readLog(f)}`);
  });
});
