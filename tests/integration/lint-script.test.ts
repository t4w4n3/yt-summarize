/**
 * Integration tests for the lint mise task (.mise/tasks/lint.ts).
 *
 * Under the unified architecture mise owns the lint graph: lint declares
 * only `depends=[...seven linters...]` (never `sources`), mise runs those
 * in parallel (jobs=8) and caches each leaf by content hash. A flagged
 * invocation (--fix/--changed/--fail-fast) cannot be forwarded through
 * depends, so the task body falls back to the sequential spawner for
 * flagged runs (which is also what --fail-fast means).
 *
 * Drives the real task via the real node binary with a fake mise binary.
 * The real linters stay manual (`mise run lint`).
 *
 * Category: integration — real subprocess (node task), faked mise.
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'mise'),
    [
      '#!/bin/sh',
      'echo "mise $@" >> "$FAKE_STATE/calls.log"',
      'if [ "$2" = "lint-js" ]; then exit $FAKE_LINTJS_EXIT; fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, state };
}

function runTask(
  f: { bin: string; state: string },
  usage: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'lint.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      MISE_METRICS: '0',
      FAKE_LINTJS_EXIT: '0',
      usage_fix: 'false',
      usage_changed: 'false',
      usage_fail_fast: 'false',
      ...usage,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('lint task', () => {
  it('delegates the seven linters to mise via depends and passes without spawning', () => {
    const source = fs.readFileSync(path.join(ROOT, '.mise', 'tasks', 'lint.ts'), 'utf8');
    assert.ok(
      source.includes(
        'depends=["lint-types", "lint-js", "lint-shell", "lint-yaml", "lint-md", "lint-containerfile", "lint-compose"]',
      ),
      `expected the depends aggregator declaration, got:\n${source}`,
    );
    assert.ok(!source.includes('sources='), 'an aggregator must never declare sources');

    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('all linters passed'), `got: ${run.stdout}`);
    assert.ok(!fs.existsSync(path.join(f.state, 'calls.log')), 'a flagless run must not spawn linters itself');
  });

  it('forwards --fix --changed to every linter', () => {
    const f = makeFixture();
    const run = runTask(f, { usage_fix: 'true', usage_changed: 'true' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const calls = fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8');
    assert.ok(calls.includes('mise run lint-js --fix --changed'), `args must be forwarded, got: ${calls}`);
  });

  it('forwards failures while running flagged linters, then stops early with --fail-fast', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_LINTJS_EXIT: '1', usage_fix: 'true' });
    assert.equal(run.status, 1, `a failing linter must exit 1, got ${run.status}`);
    assert.ok(
      fs.readFileSync(path.join(f.state, 'calls.log'), 'utf8').includes('mise run lint-compose'),
      'every linter must run without --fail-fast',
    );

    const f2 = makeFixture();
    const run2 = runTask(f2, { FAKE_LINTJS_EXIT: '1', usage_fix: 'true', usage_fail_fast: 'true' });
    assert.equal(run2.status, 1, `a failing linter must exit 1, got ${run2.status}`);
    assert.ok(run2.stderr.includes("fail-fast: stopping after 'lint-js' failed"), `got: ${run2.stderr}`);
    const calls2 = fs.readFileSync(path.join(f2.state, 'calls.log'), 'utf8');
    assert.ok(
      calls2.startsWith('mise run lint-types --fix\nmise run lint-js --fix\n'),
      `fail-fast must stop after lint-js, got:\n${calls2}`,
    );
    assert.ok(!calls2.includes('lint-compose'), 'no linter may run after the failure');
  });
});
