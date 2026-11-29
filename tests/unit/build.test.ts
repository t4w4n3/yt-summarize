/**
 * Unit tests — scripts/build.ts (container image build, phase 7).
 *
 * Category: unit — the CACHE_BUST derivation and exit-code propagation with
 * stubbed git/compose runners. The real build stays manual (`mise run build`).
 *
 * Why these exist: a build that drops the dirty suffix (or the HEAD sha)
 * would reuse a stale image cache; a swallowed exit code would report a
 * failed build as green.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type BuildDeps, runBuild } from '../../scripts/build.ts';

function stubDeps(overrides: Partial<BuildDeps> = {}): { deps: BuildDeps; seen: string[] } {
  const seen: string[] = [];
  const deps: BuildDeps = {
    gitHead: () => 'abc123',
    gitPorcelain: () => '',
    nowSeconds: () => 1700000000,
    runComposeBuild: (cacheBust) => {
      seen.push(cacheBust);
      return 0;
    },
    ...overrides,
  };
  return { deps, seen };
}

describe('build — runBuild', () => {
  it('builds with the HEAD sha as CACHE_BUST on a clean tree', () => {
    const s = stubDeps();
    const status = runBuild(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.seen, ['abc123'], `CACHE_BUST must be the HEAD sha, got: ${s.seen.join(',')}`);
  });

  it('suffixes CACHE_BUST with a dirty digest on a dirty tree', () => {
    const s = stubDeps({ gitPorcelain: () => ' M file\n' });
    const status = runBuild(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.seen.length, 1, 'compose build must be called exactly once');
    assert.match(
      s.seen[0] ?? '',
      /^abc123-dirty-[0-9a-f]{8}$/,
      `CACHE_BUST must be HEAD-dirty-<8 hex>, got: ${s.seen[0]}`,
    );
  });

  it('falls back to epoch seconds when git HEAD is unavailable', () => {
    const s = stubDeps({ gitHead: () => null });
    const status = runBuild(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.seen, ['1700000000'], `CACHE_BUST must be the epoch seconds, got: ${s.seen.join(',')}`);
  });

  it('propagates the compose build exit code', () => {
    const s = stubDeps({ runComposeBuild: () => 2 });
    const status = runBuild(s.deps);
    assert.equal(status, 2, `a compose build failure must propagate, got ${status}`);
  });
});
