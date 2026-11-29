/**
 * Unit tests — scripts/test-stack.ts (stack e2e specs, phase 7).
 *
 * Category: unit — the pnpm invocation and exit-code propagation with a
 * stubbed runner. The real specs stay manual (`mise run test-stack`).
 *
 * Why these exist: a test-stack task that runs the wrong pnpm script or
 * swallows the exit code would report green stack specs when they failed.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runTestStack, type TestStackDeps } from '../../scripts/test-stack.ts';

function stubDeps(status: number): { deps: TestStackDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: TestStackDeps = {
    runPnpm: (script) => {
      calls.push(script);
      return status;
    },
  };
  return { deps, calls };
}

describe('test-stack — runTestStack', () => {
  it('runs pnpm run test:e2e:stack and exits 0 when it succeeds', () => {
    const s = stubDeps(0);
    const status = runTestStack(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      s.calls,
      ['test:e2e:stack'],
      `pnpm must be called with exactly "test:e2e:stack", got: ${s.calls.join(',')}`,
    );
  });

  it('propagates the pnpm exit code', () => {
    const s = stubDeps(2);
    const status = runTestStack(s.deps);
    assert.equal(status, 2, `a pnpm failure must propagate, got ${status}`);
    assert.deepEqual(s.calls, ['test:e2e:stack'], 'pnpm must be called exactly once');
  });
});
