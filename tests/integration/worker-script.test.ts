/**
 * Integration tests for the worker mise task (.mise/tasks/worker.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `node` binary. The real worker stays
 * manual (`mise run worker`). Signal forwarding is pinned by the app
 * integration spec (shared scripts/run-server.ts).
 *
 * Category: integration — real subprocess (node task), faked worker.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'node'),
    [
      '#!/bin/sh',
      'echo "args: $@" >> "$FAKE_STATE/node.log"',
      'echo "DATA_DIR=$DATA_DIR" >> "$FAKE_STATE/node.log"',
      'echo "ARTIFACTS_DIR=$ARTIFACTS_DIR" >> "$FAKE_STATE/node.log"',
      'exit $FAKE_NODE_EXIT',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, root, state };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const env: Record<string, string> = {
    ...process.env,
    PATH: `${f.bin}:${process.env.PATH ?? ''}`,
    MISE_PROJECT_ROOT: f.root,
    FAKE_STATE: f.state,
    MISE_METRICS: '0',
    FAKE_NODE_EXIT: '0',
    usage_data_dir: '',
    usage_artifacts_dir: '',
    DATA_DIR: '',
    ARTIFACTS_DIR: '',
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'worker.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readState(f: Fixture, name: string): string {
  const file = path.join(f.state, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

describe('worker task — worker launch', () => {
  it('creates both dirs, prints the notes and runs worker.ts with the resolved env', () => {
    const f = makeFixture();
    const dataDir = path.join(f.root, 'my-data');
    const artifactsDir = path.join(f.root, 'my-artifacts');
    const run = runTask(f, { usage_data_dir: dataDir, usage_artifacts_dir: artifactsDir });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(fs.existsSync(dataDir), true, `the data dir ${dataDir} must be created`);
    assert.equal(fs.existsSync(artifactsDir), true, `the artifacts dir ${artifactsDir} must be created`);
    assert.ok(
      run.stdout.includes(
        'NOTE: paid stages decrypt the OpenRouter key from /secrets (a container mount); a local worker marks',
      ),
      `the first note line must print, got: ${run.stdout}`,
    );
    assert.ok(
      run.stdout.includes('      transcribe/summarize jobs failed. Use this task to iterate on db.ts/worker.ts only.'),
      `the second note line must print, got: ${run.stdout}`,
    );
    assert.ok(run.stdout.includes('      For the real pipeline run: mise run up'), `got: ${run.stdout}`);
    assert.ok(
      run.stdout.includes(`Local worker: data=${dataDir} artifacts=${artifactsDir}`),
      `the local worker line must print, got: ${run.stdout}`,
    );
    const nodeLog = readState(f, 'node.log');
    assert.ok(nodeLog.includes('src/infrastructure/inbound/worker.ts'), `worker.ts must run, got: ${nodeLog}`);
    assert.ok(nodeLog.includes(`DATA_DIR=${dataDir}`), `DATA_DIR must reach the worker, got: ${nodeLog}`);
    assert.ok(
      nodeLog.includes(`ARTIFACTS_DIR=${artifactsDir}`),
      `ARTIFACTS_DIR must reach the worker, got: ${nodeLog}`,
    );
  });

  it('falls back to the USAGE defaults when usage_* and env are empty', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('Local worker: data=.local/data artifacts=.local/artifacts'), `got: ${run.stdout}`);
    assert.equal(fs.existsSync(path.join(f.root, '.local', 'data')), true, 'the default data dir must be created');
    assert.equal(
      fs.existsSync(path.join(f.root, '.local', 'artifacts')),
      true,
      'the default artifacts dir must be created',
    );
    const nodeLog = readState(f, 'node.log');
    assert.ok(nodeLog.includes('DATA_DIR=.local/data'), `got: ${nodeLog}`);
    assert.ok(nodeLog.includes('ARTIFACTS_DIR=.local/artifacts'), `got: ${nodeLog}`);
  });

  it('propagates the worker exit code', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_NODE_EXIT: '4' });
    assert.equal(run.status, 4, `the worker exit code must propagate, got ${run.status}`);
  });
});
