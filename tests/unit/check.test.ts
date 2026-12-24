/**
 * Unit tests — scripts/check.ts (full gate, phase 5).
 *
 * Category: unit — the task order and the status collection with a
 * stubbed runner. The real gate stays manual (`mise run check`).
 *
 * Why these exist: check is the pre-push front door — a reordered or
 * dropped step would leave a hole in the gate, and a stopped-on-first-
 * failure loop would hide the later steps' results from the operator.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHECK_TASKS, type CheckDeps, runCheck } from '../../scripts/check.ts';

function stubDeps(statuses: number[]): { deps: CheckDeps; calls: string[]; out: string[]; err: string[] } {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let index = 0;
  const deps: CheckDeps = {
    run: (task) => {
      calls.push(task);
      return statuses[index++] ?? 0;
    },
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return { deps, calls, out, err };
}

describe('check — CHECK_TASKS', () => {
  it('is doctor, lint, test, security, security-images in that order', () => {
    assert.deepEqual([...CHECK_TASKS], ['doctor', 'lint', 'test', 'security', 'security-images']);
  });
});

describe('check — runCheck', () => {
  it('runs every task in order and passes when all succeed', () => {
    const s = stubDeps([0, 0, 0, 0, 0]);
    const status = runCheck(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, ['doctor', 'lint', 'test', 'security', 'security-images']);
    assert.deepEqual(s.out, [
      '── mise run doctor',
      '── mise run lint',
      '── mise run test',
      '── mise run security',
      '── mise run security-images',
      'all checks passed (doctor, lint, test, security, security-images)',
    ]);
    assert.deepEqual(s.err, []);
  });

  it('keeps running after a failure and exits 1 with the FAILED line on stderr', () => {
    const s = stubDeps([0, 0, 1, 0]);
    const status = runCheck(s.deps);
    assert.equal(status, 1, `a failing step must exit 1, got ${status}`);
    assert.deepEqual(
      s.calls,
      ['doctor', 'lint', 'test', 'security', 'security-images'],
      'a test failure must not stop security',
    );
    assert.deepEqual(s.err, ['check FAILED (see output above)']);
    assert.ok(!s.out.includes('all checks passed (doctor, lint, test, security, security-images)'));
  });
});
