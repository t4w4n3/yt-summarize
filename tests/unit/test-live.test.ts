/**
 * Unit tests — scripts/test-live.ts (live tests, phase 7).
 *
 * Category: unit — the pnpm invocation and exit-code propagation with a
 * stubbed runner. The real live tests stay manual (`mise run test-live`,
 * opt-in, consume real tokens).
 *
 * Why these exist: a test-live task that runs the wrong pnpm script or
 * swallows the exit code would misreport the live gate.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runTestLive, type TestLiveDeps } from '../../scripts/test-live.ts';

function stubDeps(status: number): { deps: TestLiveDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: TestLiveDeps = {
    runPnpm: (script) => {
      calls.push(script);
      return status;
    },
  };
  return { deps, calls };
}

describe('test-live — runTestLive', () => {
  it('runs pnpm run test:live and exits 0 when it succeeds', () => {
    const s = stubDeps(0);
    const status = runTestLive(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, ['test:live'], `pnpm must be called with exactly "test:live", got: ${s.calls.join(',')}`);
  });

  it('propagates the pnpm exit code', () => {
    const s = stubDeps(2);
    const status = runTestLive(s.deps);
    assert.equal(status, 2, `a pnpm failure must propagate, got ${status}`);
    assert.deepEqual(s.calls, ['test:live'], 'pnpm must be called exactly once');
  });
});
