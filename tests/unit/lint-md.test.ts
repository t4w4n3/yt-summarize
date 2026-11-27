/**
 * Unit tests — scripts/lint-md.ts (Markdown lint, phase 6).
 *
 * Category: unit — file selection, args and verdict with stubbed deps.
 * The real markdownlint run stays manual (`mise run lint-md`).
 *
 * Why these exist: the repo config (.markdownlint.yaml) must reach
 * markdownlint, prompt templates must stay excluded (they are not
 * documents), and an empty tree must be a no-op.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LintMdDeps, lintMdArgs, runLintMd } from '../../scripts/lint-md.ts';

interface Stub {
  deps: LintMdDeps;
  calls: string[];
  lintArgs: string[][];
  out: string[];
  lintStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const lintArgs: string[][] = [];
  const out: string[] = [];
  const holder = { lintStatus: 0, listed: [] as string[] };
  const deps: LintMdDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    runMarkdownlint: (args) => {
      lintArgs.push(args);
      return holder.lintStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    lintArgs,
    out,
    get lintStatus() {
      return holder.lintStatus;
    },
    set lintStatus(value: number) {
      holder.lintStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-md — lintMdArgs', () => {
  it('passes the repo config and the files to pnpm exec markdownlint', () => {
    assert.deepEqual(lintMdArgs(['README.md']), [
      'exec',
      'markdownlint',
      '--config',
      '.markdownlint.yaml',
      'README.md',
    ]);
  });
});

describe('lint-md — runLintMd', () => {
  it('lints every tracked Markdown file and prints the OK line', () => {
    const s = stubDeps();
    s.listed = ['README.md', 'docs/guide.md'];
    assert.equal(runLintMd([], false, s.deps), 0);
    assert.deepEqual(s.calls, ['list md all']);
    assert.deepEqual(s.lintArgs, [
      ['exec', 'markdownlint', '--config', '.markdownlint.yaml', 'README.md', 'docs/guide.md'],
    ]);
    assert.deepEqual(s.out, ['markdown lint OK (2 file(s))']);
  });

  it('lists only changed Markdown files with --changed', () => {
    const s = stubDeps();
    s.listed = ['README.md'];
    runLintMd([], true, s.deps);
    assert.deepEqual(s.calls, ['list md --changed']);
  });

  it('prefers explicit files over the git list', () => {
    const s = stubDeps();
    runLintMd(['x.md'], false, s.deps);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.lintArgs, [['exec', 'markdownlint', '--config', '.markdownlint.yaml', 'x.md']]);
  });

  it('is a no-op when no Markdown files are found', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintMd([], false, s.deps), 0);
    assert.deepEqual(s.out, ['no Markdown files']);
    assert.deepEqual(s.lintArgs, [], 'markdownlint must not run with zero files');
  });

  it('propagates a markdownlint failure without printing OK', () => {
    const s = stubDeps();
    s.listed = ['README.md'];
    s.lintStatus = 1;
    assert.equal(runLintMd([], false, s.deps), 1, 'a markdownlint failure must propagate (shell set -e)');
    assert.deepEqual(s.out, [], 'the OK line must not print after a failure');
  });
});
