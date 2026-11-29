/**
 * Unit tests — scripts/test.ts (full hermetic gate, phase 7).
 *
 * Category: unit — the pnpm invocation and exit-code propagation with a
 * stubbed runner. The real gate stays manual (`mise run test`).
 *
 * Why these exist: a test task that runs the wrong pnpm script or swallows
 * the exit code would report a green gate when the suite actually failed.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runTest, type TestDeps } from '../../scripts/test.ts';

function stubDeps(status: number): { deps: TestDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: TestDeps = {
    runPnpm: (script) => {
      calls.push(script);
      return status;
    },
  };
  return { deps, calls };
}

describe('test — runTest', () => {
  it('runs pnpm run test and exits 0 when it succeeds', () => {
    const s = stubDeps(0);
    const status = runTest(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, ['test'], `pnpm must be called with exactly "test", got: ${s.calls.join(',')}`);
  });

  it('propagates the pnpm exit code', () => {
    const s = stubDeps(2);
    const status = runTest(s.deps);
    assert.equal(status, 2, `a pnpm failure must propagate, got ${status}`);
    assert.deepEqual(s.calls, ['test'], 'pnpm must be called exactly once');
  });
});
