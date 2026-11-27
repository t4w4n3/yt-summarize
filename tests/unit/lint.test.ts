/**
 * Unit tests — scripts/lint.ts (lint gate, phase 5).
 *
 * Category: unit — the task order, the forwarded args and the fail-fast
 * behaviour with a stubbed runner. The real linters stay manual
 * (`mise run lint`).
 *
 * Why these exist: the lint-* split is load-bearing for hk.pkl — a
 * reordered, merged or dropped linter breaks the parallel gate. The
 * --fail-fast stop and the --fix/--changed forwarding are the only
 * branching behaviour and must be pinned exactly.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LINT_TASKS, type LintDeps, type LintFlags, lintArgs, runLint } from '../../scripts/lint.ts';

const NO_FLAGS: LintFlags = { fix: false, changed: false, failFast: false };

describe('lint — LINT_TASKS / lintArgs', () => {
  it('is the seven linters in order, never merged', () => {
    assert.deepEqual(
      [...LINT_TASKS],
      ['lint-types', 'lint-js', 'lint-shell', 'lint-yaml', 'lint-md', 'lint-containerfile', 'lint-compose'],
    );
  });

  it('forwards --fix and --changed, never --fail-fast', () => {
    assert.deepEqual(lintArgs(NO_FLAGS), []);
    assert.deepEqual(lintArgs({ ...NO_FLAGS, fix: true }), ['--fix']);
    assert.deepEqual(lintArgs({ ...NO_FLAGS, changed: true }), ['--changed']);
    assert.deepEqual(lintArgs({ ...NO_FLAGS, fix: true, changed: true, failFast: true }), ['--fix', '--changed']);
  });
});

function stubDeps(statuses: number[]): { deps: LintDeps; calls: string[]; out: string[]; err: string[] } {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let index = 0;
  const deps: LintDeps = {
    run: (task, args) => {
      calls.push(`${task} ${args.join(' ')}`.trimEnd());
      return statuses[index++] ?? 0;
    },
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return { deps, calls, out, err };
}

describe('lint — runLint', () => {
  it('runs every linter with the forwarded args and passes when all succeed', () => {
    const s = stubDeps([0, 0, 0, 0, 0, 0, 0]);
    const status = runLint({ ...NO_FLAGS, fix: true, changed: true }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.calls.length, 7, 'all seven linters must run');
    assert.ok(
      s.calls.every((c) => c.endsWith('--fix --changed')),
      `args must be forwarded to every linter, got: ${s.calls}`,
    );
    assert.equal(s.out[0], '── mise run lint-types --fix --changed');
    assert.equal(s.out[s.out.length - 1], 'all linters passed');
    assert.deepEqual(s.err, []);
  });

  it('prints the header with a trailing space when no args are forwarded (shell default)', () => {
    const s = stubDeps([0, 0, 0, 0, 0, 0, 0]);
    runLint(NO_FLAGS, s.deps);
    assert.equal(s.out[0], '── mise run lint-types ', 'the empty-args header keeps its trailing space');
  });

  it('keeps running after a failure without --fail-fast', () => {
    const s = stubDeps([0, 1, 0, 0, 0, 0, 0]);
    const status = runLint(NO_FLAGS, s.deps);
    assert.equal(status, 1, `a failing linter must exit 1, got ${status}`);
    assert.equal(s.calls.length, 7, 'every linter must run without --fail-fast');
    assert.deepEqual(s.err, ['lint FAILED (see output above)']);
  });

  it('stops after the first failure with --fail-fast', () => {
    const s = stubDeps([0, 1, 0, 0, 0, 0, 0]);
    const status = runLint({ ...NO_FLAGS, failFast: true }, s.deps);
    assert.equal(status, 1, `a failing linter must exit 1, got ${status}`);
    assert.deepEqual(s.calls, ['lint-types', 'lint-js'], 'no linter may run after the failure');
    assert.deepEqual(s.err, ["fail-fast: stopping after 'lint-js' failed", 'lint FAILED (see output above)']);
  });
});
