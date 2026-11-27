/**
 * Integration tests for the setup mise task (.mise/tasks/setup.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT (.env.example, scripts/sync-secrets.ts) and fake
 * pnpm/node/mise binaries. The real pnpm/GPG/Mullvad run stays manual
 * (`mise run setup`).
 *
 * Category: integration — real subprocess (node task), faked pnpm/mise.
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

function makeFixture(): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(root, '.env.example'), 'PORT=8080\n# example only\n');
  fs.writeFileSync(path.join(root, 'scripts', 'sync-secrets.ts'), '// dummy — faked node runs it\n');

  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('pnpm', [
    '#!/bin/sh',
    'echo "$@" >> "$FAKE_STATE/pnpm.log"',
    'if [ "$1" = "install" ]; then exit $FAKE_PNPM_INSTALL_EXIT; fi',
    'if [ "$1" = "exec" ]; then exit $FAKE_PNPM_EXEC_EXIT; fi',
    'exit 0',
  ]);
  writeFake('node', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/node.log"', 'exit $FAKE_NODE_EXIT']);
  writeFake('mise', ['#!/bin/sh', 'echo "$@" >> "$FAKE_STATE/mise.log"', 'exit $FAKE_MISE_EXIT']);
  return { bin, root, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'setup.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_PNPM_INSTALL_EXIT: '0',
      FAKE_PNPM_EXEC_EXIT: '0',
      FAKE_NODE_EXIT: '0',
      FAKE_MISE_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readLog(f: Fixture, name: string): string {
  const file = path.join(f.state, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('setup task — fresh checkout', () => {
  it('creates .env from the example, installs deps + browser, syncs secrets and inits Mullvad', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(
      fs.readFileSync(path.join(f.root, '.env'), 'utf8'),
      'PORT=8080\n# example only\n',
      'the .env must be a verbatim copy of the example',
    );
    assert.ok(
      run.stdout.includes('Created .env from .env.example (tune PORT / model settings there).'),
      `the created message must print, got: ${run.stdout}`,
    );
    const pnpmLog = readLog(f, 'pnpm.log');
    assert.ok(pnpmLog.includes('install --frozen-lockfile'), `deps must be installed frozen, got: ${pnpmLog}`);
    assert.ok(pnpmLog.includes('exec playwright install chromium'), `the browser must be installed, got: ${pnpmLog}`);
    assert.ok(readLog(f, 'node.log').includes('sync-secrets.ts'), 'sync-secrets must run via node');
    assert.ok(readLog(f, 'mise.log').includes('run mullvad init'), 'Mullvad must be initialised via mise');
    assert.ok(
      run.stdout.includes('Mullvad VPN (YouTube downloads) — paire de clés WireGuard:'),
      'the Mullvad header must print',
    );
    assert.ok(run.stdout.includes('Setup complete.'), 'setup must close with the completion line');
    assert.ok(run.stdout.includes('mise run up'), 'the next steps must be printed');
  });

  it('leaves an existing .env untouched', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(f.root, '.env'), 'PORT=9999\n');
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.equal(
      fs.readFileSync(path.join(f.root, '.env'), 'utf8'),
      'PORT=9999\n',
      'the existing .env must not be overwritten',
    );
    assert.ok(run.stdout.includes('.env already exists; leaving it untouched.'), `got: ${run.stdout}`);
  });
});

describe('setup task — failures', () => {
  it('aborts with the pnpm exit code when the install fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_PNPM_INSTALL_EXIT: '3' });
    assert.equal(run.status, 3, `the pnpm exit code must propagate, got ${run.status}`);
    assert.ok(
      !readLog(f, 'pnpm.log').includes('playwright'),
      'the browser install must not run after a failed install',
    );
    assert.ok(!run.stdout.includes('Setup complete.'), 'setup must not claim completion');
  });

  it('aborts with the playwright exit code when the browser install fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_PNPM_EXEC_EXIT: '2' });
    assert.equal(run.status, 2, `the playwright exit code must propagate, got ${run.status}`);
    assert.equal(readLog(f, 'mise.log'), '', 'Mullvad init must not run after a failed browser install');
  });

  it('warns and continues when sync-secrets fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_EXIT: '1' });
    assert.equal(run.status, 0, `a secrets failure must not fail setup, got ${run.status}`);
    assert.ok(
      run.stdout.includes('(secrets sync skipped — GPG source absent, placeholders created)'),
      `got: ${run.stdout}`,
    );
    assert.ok(run.stdout.includes('Setup complete.'), 'setup must still complete');
  });

  it('warns and continues when Mullvad init fails', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_MISE_EXIT: '1' });
    assert.equal(run.status, 0, `a Mullvad failure must not fail setup, got ${run.status}`);
    assert.ok(run.stdout.includes('MULLVAD_ENABLED=false'), 'the later message must print');
    assert.ok(run.stdout.includes('Setup complete.'), 'setup must still complete');
  });

  it('skips the secrets sync when the script is absent', () => {
    const f = makeFixture();
    fs.rmSync(path.join(f.root, 'scripts', 'sync-secrets.ts'));
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.equal(readLog(f, 'node.log'), '', 'sync-secrets must not run when absent');
    assert.ok(run.stdout.includes('Setup complete.'), 'setup must still complete');
  });
});
