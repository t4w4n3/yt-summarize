/**
 * Unit tests — scripts/lint-types.ts (typecheck lint, phase 6).
 *
 * Category: unit — the OK line and exit-code propagation with a stubbed
 * runner. The real tsc run stays manual (`mise run lint-types`).
 *
 * Why these exist: a typecheck that prints OK on failure, or swallows
 * the exit code, would let broken types through the parallel hk gate.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LintTypesDeps, runLintTypes } from '../../scripts/lint-types.ts';

function stubDeps(status: number): { deps: LintTypesDeps; out: string[] } {
  const out: string[] = [];
  return {
    deps: {
      runTypecheck: () => status,
      print: (line) => out.push(line),
    },
    out,
  };
}

describe('lint-types — runLintTypes', () => {
  it('prints typecheck OK and exits 0 when the typecheck passes', () => {
    const s = stubDeps(0);
    assert.equal(runLintTypes(s.deps), 0);
    assert.deepEqual(s.out, ['typecheck OK']);
  });

  it('propagates the typecheck exit code without printing OK', () => {
    const s = stubDeps(2);
    assert.equal(runLintTypes(s.deps), 2, 'a tsc failure must propagate (shell set -e)');
    assert.deepEqual(s.out, [], 'the OK line must not print after a failed typecheck');
  });
});
