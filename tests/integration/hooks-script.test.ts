/**
 * Integration tests for the hooks mise task (.mise/tasks/hooks.ts).
 *
 * Drives the real task via the real node binary against a temporary
 * MISE_PROJECT_ROOT and a fake `git` binary. The real install stays
 * manual (`mise run hooks`).
 *
 * Category: integration — real subprocess (node task), faked git.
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
  hooks: string;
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-task-'));
  const bin = path.join(fixtureRoot, 'bin');
  const root = path.join(fixtureRoot, 'root');
  const hooks = path.join(fixtureRoot, 'hooks');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'git'),
    ['#!/bin/sh', 'echo "$FAKE_HOOKS_DIR"', 'exit $FAKE_GIT_EXIT', ''].join('\n'),
    { mode: 0o755 },
  );
  return { bin, root, hooks };
}

function runTask(
  f: Fixture,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'hooks.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      MISE_PROJECT_ROOT: f.root,
      FAKE_HOOKS_DIR: f.hooks,
      FAKE_GIT_EXIT: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('hooks task', () => {
  it('installs executable pre-commit and pre-push shims', () => {
    const f = makeFixture();
    const run = runTask(f);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    for (const hook of ['pre-commit', 'pre-push']) {
      const target = path.join(f.hooks, hook);
      assert.ok(fs.existsSync(target), `the ${hook} shim must be written`);
      assert.equal(
        fs.readFileSync(target, 'utf8'),
        `#!/bin/sh\ntest "\${HK:-1}" = "0" || exec mise x -- ./scripts/hk-hook.sh ${hook} "$@"\n`,
        `the ${hook} shim body must route through hk-hook.sh`,
      );
      assert.equal(fs.statSync(target).mode & 0o111, 0o111, `the ${hook} shim must be executable`);
      assert.ok(run.stdout.includes(`installed ${target}`), `the install must print its target, got: ${run.stdout}`);
    }
  });

  it('exits 1 and writes nothing when git cannot resolve the hooks dir', () => {
    const f = makeFixture();
    const run = runTask(f, { FAKE_GIT_EXIT: '128' });
    assert.equal(run.status, 1, `an unresolvable hooks dir must exit 1, got ${run.status}`);
    assert.equal(fs.existsSync(f.hooks), false, 'no hooks dir must be created');
  });
});
