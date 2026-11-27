/**
 * Integration tests for the app mise task (.mise/tasks/app.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `node` binary. The real HTTP server
 * stays manual (`mise run app` + curl).
 *
 * Category: integration — real subprocess (node task), faked server.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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

function makeFixture(nodeScript?: string[]): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'app-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const lines = nodeScript ?? [
    '#!/bin/sh',
    'echo "args: $@" >> "$FAKE_STATE/node.log"',
    'echo "PORT=$PORT" >> "$FAKE_STATE/node.log"',
    'echo "HOST=$HOST" >> "$FAKE_STATE/node.log"',
    'echo "DATA_DIR=$DATA_DIR" >> "$FAKE_STATE/node.log"',
    'exit $FAKE_NODE_EXIT',
  ];
  fs.writeFileSync(path.join(bin, 'node'), [...lines, ''].join('\n'), { mode: 0o755 });
  return { bin, root, state };
}

function baseEnv(f: Fixture, extraEnv: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {
    ...process.env,
    PATH: `${f.bin}:${process.env.PATH ?? ''}`,
    MISE_PROJECT_ROOT: f.root,
    FAKE_STATE: f.state,
    MISE_METRICS: '0',
    FAKE_NODE_EXIT: '0',
    usage_port: '',
    usage_host: '',
    PORT: '',
    HOST: '',
    DATA_DIR: '',
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'app.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: baseEnv(f, extraEnv),
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readState(f: Fixture, name: string): string {
  const file = path.join(f.state, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('app task — server launch', () => {
  it('creates the data dir, prints the URL and runs http.ts with the resolved env', () => {
    const f = makeFixture();
    const dataDir = path.join(f.root, 'my-data');
    const run = runTask(f, { usage_port: '9000', usage_host: '0.0.0.0', DATA_DIR: dataDir });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(
      run.stdout,
      `App: http://localhost:9000/  (jobs DB in ${dataDir})\n`,
      `stdout must be exactly the URL line, got: ${run.stdout}`,
    );
    assert.equal(fs.existsSync(dataDir), true, `the data dir ${dataDir} must be created`);
    const nodeLog = readState(f, 'node.log');
    assert.ok(nodeLog.includes('src/infrastructure/inbound/http.ts'), `http.ts must run, got: ${nodeLog}`);
    assert.ok(nodeLog.includes('PORT=9000'), `PORT must reach the server, got: ${nodeLog}`);
    assert.ok(nodeLog.includes('HOST=0.0.0.0'), `HOST must reach the server, got: ${nodeLog}`);
    assert.ok(nodeLog.includes(`DATA_DIR=${dataDir}`), `DATA_DIR must reach the server, got: ${nodeLog}`);
  });

  it('falls back to the USAGE defaults when usage_* and env are empty', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(
      run.stdout.includes('App: http://localhost:8080/  (jobs DB in .local/data)'),
      `the default URL line must print, got: ${run.stdout}`,
    );
    assert.equal(
      fs.existsSync(path.join(f.root, '.local', 'data')),
      true,
      'the default .local/data dir must be created under the project root',
    );
    const nodeLog = readState(f, 'node.log');
    assert.ok(nodeLog.includes('PORT=8080'), `got: ${nodeLog}`);
    assert.ok(nodeLog.includes('HOST=127.0.0.1'), `the default host must be loopback, got: ${nodeLog}`);
  });

  it('propagates the server exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_EXIT: '5' });
    assert.equal(run.status, 5, `the server exit code must propagate, got ${run.status}`);
  });
});

describe('app task — signal forwarding', () => {
  it('forwards SIGTERM to the server child instead of orphaning it', async () => {
    const f = makeFixture([
      '#!/bin/sh',
      'echo "$$" > "$FAKE_STATE/child.pid"',
      'trap \'echo term >> "$FAKE_STATE/term.log"; exit 42\' TERM',
      'echo ready > "$FAKE_STATE/ready"',
      'while true; do sleep 0.2; done',
    ]);
    const dataDir = path.join(f.root, 'data');
    const child = spawn(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'app.ts')], {
      cwd: ROOT,
      env: baseEnv(f, { usage_port: '18099', DATA_DIR: dataDir }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(path.join(f.state, 'ready'))) {
      assert.ok(Date.now() < deadline, `the fake server never became ready; stdout: ${stdout}; stderr: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const childPid = Number(fs.readFileSync(path.join(f.state, 'child.pid'), 'utf8').trim());
    child.kill('SIGTERM');
    const exit = await Promise.race([
      new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.on('close', (code, signal) => resolve({ code, signal }));
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
    ]);
    if (exit === null) {
      child.kill('SIGKILL');
      try {
        process.kill(childPid, 'SIGKILL');
      } catch {}
      assert.fail('the task never exited after SIGTERM (the signal was not forwarded to the server child)');
    }
    assert.equal(
      exit.code,
      42,
      `the child exit code must propagate after SIGTERM, got ${exit.code}; stderr: ${stderr}`,
    );
    assert.ok(
      readState(f, 'term.log').includes('term'),
      'the forwarded SIGTERM must reach the server child (its trap must write term.log)',
    );
    assert.throws(() => process.kill(childPid, 0), 'the server child must not survive the task process (orphan check)');
  });
});
