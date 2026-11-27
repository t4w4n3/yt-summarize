/**
 * Unit tests — scripts/lint-shell.ts (shellcheck + shfmt, phase 6).
 *
 * Category: unit — headers, args and stop-on-failure with stubbed deps.
 * The real shellcheck/shfmt runs stay manual (`mise run lint-shell`).
 *
 * Why these exist: the shellcheck exclusions encode this repo's shell
 * conventions — dropping one would fail the gate on style the project
 * deliberately keeps — and a shellcheck failure must stop before
 * shfmt (shell set -e), while --fix must rewrite, not just diff.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type LintShellDeps,
  lintShellcheckArgs,
  lintShfmtArgs,
  runLintShell,
  SHELLCHECK_EXCLUDES,
} from '../../scripts/lint-shell.ts';

interface Stub {
  deps: LintShellDeps;
  calls: string[];
  shellcheckArgs: string[][];
  shfmtArgs: string[][];
  out: string[];
  shellcheckStatus: number;
  shfmtStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const shellcheckArgs: string[][] = [];
  const shfmtArgs: string[][] = [];
  const out: string[] = [];
  const holder = { shellcheckStatus: 0, shfmtStatus: 0, listed: [] as string[] };
  const deps: LintShellDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    runShellcheck: (args) => {
      shellcheckArgs.push(args);
      return holder.shellcheckStatus;
    },
    runShfmt: (args) => {
      shfmtArgs.push(args);
      return holder.shfmtStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    shellcheckArgs,
    shfmtArgs,
    out,
    get shellcheckStatus() {
      return holder.shellcheckStatus;
    },
    set shellcheckStatus(value: number) {
      holder.shellcheckStatus = value;
    },
    get shfmtStatus() {
      return holder.shfmtStatus;
    },
    set shfmtStatus(value: number) {
      holder.shfmtStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-shell — args', () => {
  it('runs shellcheck at style severity with all optional checks minus the repo exclusions', () => {
    assert.deepEqual(lintShellcheckArgs(['a.sh']), [
      '--severity=style',
      '--external-sources',
      '--enable=all',
      '-e',
      'SC2250,SC2292,SC2312,SC2310,SC2154,SC1091',
      'a.sh',
    ]);
    assert.equal(SHELLCHECK_EXCLUDES, 'SC2250,SC2292,SC2312,SC2310,SC2154,SC1091');
  });

  it('diffs with shfmt by default and rewrites with --fix', () => {
    assert.deepEqual(lintShfmtArgs({ fix: false, changed: false }, ['a.sh']), ['-i', '2', '-ci', '-bn', '-d', 'a.sh']);
    assert.deepEqual(lintShfmtArgs({ fix: true, changed: false }, ['a.sh']), ['-i', '2', '-ci', '-bn', '-w', 'a.sh']);
  });
});

describe('lint-shell — runLintShell', () => {
  it('runs shellcheck then shfmt diff and prints both OK lines', () => {
    const s = stubDeps();
    s.listed = ['a.sh', 'b.sh'];
    assert.equal(runLintShell({ fix: false, changed: false }, [], s.deps), 0);
    assert.deepEqual(s.calls, ['list sh all']);
    assert.deepEqual(s.out, [
      '── shellcheck --severity=style --enable=all',
      'shellcheck OK (2 file(s))',
      '── shfmt (-i 2 -ci -bn)',
      'shfmt OK (no diff)',
    ]);
    assert.deepEqual(s.shfmtArgs, [['-i', '2', '-ci', '-bn', '-d', 'a.sh', 'b.sh']]);
  });

  it('rewrites in place with --fix', () => {
    const s = stubDeps();
    s.listed = ['a.sh'];
    runLintShell({ fix: true, changed: false }, [], s.deps);
    assert.deepEqual(s.shfmtArgs, [['-i', '2', '-ci', '-bn', '-w', 'a.sh']]);
    assert.equal(s.out[s.out.length - 1], 'shfmt rewrote files in place');
  });

  it('lists only changed shell files with --changed', () => {
    const s = stubDeps();
    s.listed = ['a.sh'];
    runLintShell({ fix: false, changed: true }, [], s.deps);
    assert.deepEqual(s.calls, ['list sh --changed']);
  });

  it('prefers explicit files over the git list', () => {
    const s = stubDeps();
    runLintShell({ fix: false, changed: false }, ['x.sh'], s.deps);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.shellcheckArgs, [
      ['--severity=style', '--external-sources', '--enable=all', '-e', SHELLCHECK_EXCLUDES, 'x.sh'],
    ]);
  });

  it('is a no-op when no shell scripts are found', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintShell({ fix: false, changed: false }, [], s.deps), 0);
    assert.deepEqual(s.out, ['no shell scripts']);
    assert.deepEqual(s.shellcheckArgs, [], 'shellcheck must not run with zero files');
    assert.deepEqual(s.shfmtArgs, [], 'shfmt must not run with zero files');
  });

  it('stops before shfmt when shellcheck fails', () => {
    const s = stubDeps();
    s.listed = ['a.sh'];
    s.shellcheckStatus = 1;
    assert.equal(runLintShell({ fix: false, changed: false }, [], s.deps), 1, 'a shellcheck failure must propagate');
    assert.deepEqual(s.shfmtArgs, [], 'shfmt must not run after a shellcheck failure (shell set -e)');
    assert.deepEqual(s.out, ['── shellcheck --severity=style --enable=all'], 'no OK line may print after a failure');
  });

  it('propagates a shfmt diff without printing the shfmt OK line', () => {
    const s = stubDeps();
    s.listed = ['a.sh'];
    s.shfmtStatus = 1;
    assert.equal(runLintShell({ fix: false, changed: false }, [], s.deps), 1, 'a formatting diff must fail the lint');
    assert.deepEqual(s.out, [
      '── shellcheck --severity=style --enable=all',
      'shellcheck OK (1 file(s))',
      '── shfmt (-i 2 -ci -bn)',
    ]);
  });
});
