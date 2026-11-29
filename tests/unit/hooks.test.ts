/**
 * Unit tests — scripts/hooks.ts (git hooks installer, phase 7).
 *
 * Category: unit — the shim content and the install loop with stubbed
 * git/filesystem runners. The real install stays manual (`mise run hooks`).
 *
 * Why these exist: a shim pointing at the wrong hook name (or without the
 * HK opt-out) would route the gate wrong and break the agent-commit
 * temp-file convention documented in AGENTS.md.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HOOKS, type HooksDeps, hookShim, runHooks } from '../../scripts/hooks.ts';

describe('hooks — HOOKS', () => {
  it('installs pre-commit and pre-push in that order', () => {
    assert.deepEqual([...HOOKS], ['pre-commit', 'pre-push']);
  });
});

describe('hooks — hookShim', () => {
  it('routes the named hook through hk-hook.sh with the HK opt-out', () => {
    assert.equal(
      hookShim('pre-commit'),
      `#!/bin/sh\ntest "\${HK:-1}" = "0" || exec mise x -- ./scripts/hk-hook.sh pre-commit "$@"\n`,
      'the pre-commit shim must exec hk-hook.sh pre-commit unless HK=0',
    );
    assert.equal(
      hookShim('pre-push'),
      `#!/bin/sh\ntest "\${HK:-1}" = "0" || exec mise x -- ./scripts/hk-hook.sh pre-push "$@"\n`,
      'the pre-push shim must name pre-push, not pre-commit',
    );
  });
});

function stubDeps(): { deps: HooksDeps; dirs: string[]; writes: [string, string][]; printed: string[] } {
  const dirs: string[] = [];
  const writes: [string, string][] = [];
  const printed: string[] = [];
  const deps: HooksDeps = {
    gitHooksDir: () => '/repo/.git/hooks',
    ensureDir: (dir) => dirs.push(dir),
    writeHook: (target, content) => writes.push([target, content]),
    print: (line) => printed.push(line),
  };
  return { deps, dirs, writes, printed };
}

describe('hooks — runHooks', () => {
  it('exits 1 and writes nothing when the hooks dir cannot be resolved', () => {
    const s = stubDeps();
    const status = runHooks({ ...s.deps, gitHooksDir: () => null });
    assert.equal(status, 1, `an unresolvable hooks dir must exit 1, got ${status}`);
    assert.deepEqual(s.dirs, [], 'no directory must be created');
    assert.deepEqual(s.writes, [], 'no hook must be written');
  });

  it('creates the hooks dir and installs both shims', () => {
    const s = stubDeps();
    const status = runHooks(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.dirs, ['/repo/.git/hooks'], 'mkdir -p must target the git hooks dir');
    assert.deepEqual(
      s.writes.map(([target]) => target),
      ['/repo/.git/hooks/pre-commit', '/repo/.git/hooks/pre-push'],
      `both hooks must be written, got: ${JSON.stringify(s.writes.map(([t]) => t))}`,
    );
    assert.deepEqual(
      s.printed,
      ['installed /repo/.git/hooks/pre-commit', 'installed /repo/.git/hooks/pre-push'],
      `each install must print its target, got: ${JSON.stringify(s.printed)}`,
    );
  });
});
