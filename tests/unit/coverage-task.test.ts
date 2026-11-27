/**
 * Unit tests — scripts/coverage-task.ts (coverage entry, phase 5).
 *
 * Category: unit — argument forwarding and exit-code propagation with a
 * stubbed runner. The real coverage run stays manual (`mise run coverage`).
 *
 * Why these exist: the task is a one-line wrapper, but its whole job is
 * forwarding `-m/--min-lines` untouched and surfacing the gate's exit
 * code — a dropped argument would silently disable the coverage floor.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CoverageDeps, runCoverage } from '../../scripts/coverage-task.ts';

function stubDeps(status: number): { deps: CoverageDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: CoverageDeps = {
    run: (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      return status;
    },
  };
  return { deps, calls };
}

describe('coverage task — runCoverage', () => {
  it('forwards the argv to pnpm run coverage and propagates the exit code', () => {
    const s = stubDeps(1);
    const status = runCoverage(['-m', '80'], s.deps);
    assert.equal(status, 1, `the coverage exit code must propagate, got ${status}`);
    assert.deepEqual(s.calls, ['pnpm run coverage -m 80']);
  });

  it('forwards an empty argv and returns 0 on success', () => {
    const s = stubDeps(0);
    assert.equal(runCoverage([], s.deps), 0);
    assert.deepEqual(s.calls, ['pnpm run coverage']);
  });

  it('forwards the long --min-lines form untouched', () => {
    const s = stubDeps(0);
    runCoverage(['--min-lines', '90'], s.deps);
    assert.deepEqual(s.calls, ['pnpm run coverage --min-lines 90']);
  });
});
