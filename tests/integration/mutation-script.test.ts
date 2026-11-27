/**
 * Integration tests for the mutation mise task (.mise/tasks/mutation.ts).
 *
 * Drives the real task via the real node binary with fake npx/pnpm
 * binaries. The real Stryker run stays manual (`mise run mutation`).
 *
 * Category: integration — real subprocess (node task), faked runners.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const writeFake = (name: string, lines: string[]): void => {
    fs.writeFileSync(path.join(bin, name), [...lines, ''].join('\n'), { mode: 0o755 });
  };
  writeFake('pnpm', ['#!/bin/sh', 'echo "pnpm $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_PNPM_EXIT']);
  writeFake('npx', ['#!/bin/sh', 'echo "npx $@" >> "$FAKE_STATE/calls.log"', 'exit $FAKE_NPX_EXIT']);
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  usage: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'mutation.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      FAKE_PNPM_EXIT: '0',
      FAKE_NPX_EXIT: '0',
      usage_all: 'false',
      usage_shared: 'false',
      usage_worker: 'false',
      usage_dry: 'false',
      ...usage,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('mutation task', () => {
  it('runs the domain POC by default via pnpm run mutation', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('→ mutation: domain POC'), `got: ${run.stdout}`);
    assert.ok(run.stdout.includes('use --all for full src/, --dry for dry-run'), 'the hint line must print');
    assert.equal(fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8'), 'pnpm run mutation\n');
  });

  it('runs --all via npx stryker with the full mutate glob', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_all: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('→ mutation: domain+shared+infrastructure'), `got: ${run.stdout}`);
    assert.equal(
      fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8'),
      'npx stryker run --mutate src/domain/**/*.ts,src/shared/**/*.ts,src/infrastructure/**/*.ts\n',
    );
  });

  it('propagates the child exit code (shell exec semantics)', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_dry: 'true', FAKE_PNPM_EXIT: '5' });
    assert.equal(run.status, 5, `the Stryker exit code must propagate, got ${run.status}`);
    assert.equal(fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8'), 'pnpm run mutation:dry\n');
  });
});
