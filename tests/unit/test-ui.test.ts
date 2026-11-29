/**
 * Unit tests — scripts/test-ui.ts (UI e2e specs, phase 7).
 *
 * Category: unit — the pnpm invocation and exit-code propagation with a
 * stubbed runner. The real specs stay manual (mocked API, `mise run test-ui`).
 *
 * Why these exist: a test-ui task that runs the wrong pnpm script or swallows
 * the exit code would report green UI specs when they actually failed.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runTestUi, type TestUiDeps } from '../../scripts/test-ui.ts';

function stubDeps(status: number): { deps: TestUiDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: TestUiDeps = {
    runPnpm: (script) => {
      calls.push(script);
      return status;
    },
  };
  return { deps, calls };
}

describe('test-ui — runTestUi', () => {
  it('runs pnpm run test:e2e:ui and exits 0 when it succeeds', () => {
    const s = stubDeps(0);
    const status = runTestUi(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      s.calls,
      ['test:e2e:ui'],
      `pnpm must be called with exactly "test:e2e:ui", got: ${s.calls.join(',')}`,
    );
  });

  it('propagates the pnpm exit code', () => {
    const s = stubDeps(2);
    const status = runTestUi(s.deps);
    assert.equal(status, 2, `a pnpm failure must propagate, got ${status}`);
    assert.deepEqual(s.calls, ['test:e2e:ui'], 'pnpm must be called exactly once');
  });
});
