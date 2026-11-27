/**
 * Unit tests — scripts/lint-lib.ts (lint kind matching + git file listing).
 *
 * Category: unit — pure matching, parsing with injected fs/git fakes.
 *
 * Why these exist: every lint-* task collects its files through
 * lintListFiles. A wrong match lints the wrong files (or a lockfile, or a
 * deleted path) and the linters fail on missing paths or silently skip
 * real files. These cases pin the behaviour ported from the former
 * scripts/lint-lib.sh (deleted in phase 7).
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  lintKindMatches,
  lintListFiles,
  parseGitFileList,
  type RunGit,
  resolveLintFiles,
  splitUsageFiles,
} from '../../scripts/lint-lib.ts';

describe('lint-lib — lintKindMatches', () => {
  const cases: Array<[kind: string, path: string, expected: boolean]> = [
    // js
    ['js', 'src/app.ts', true],
    ['js', 'src/app.js', true],
    ['js', 'src/app.mjs', true],
    ['js', 'src/app.cjs', true],
    ['js', 'src/app.jsx', true],
    ['js', 'src/app.tsx', true],
    ['js', 'data.json', true],
    ['js', 'data.jsonc', true],
    ['js', 'src/style.css', false],
    ['js', 'src/app.yaml', false],
    ['js', 'scripts/tool.sh', false],
    ['js', 'src/app.TS', false],
    // sh
    ['sh', 'scripts/tool.sh', true],
    ['sh', 'scripts/tool.bash', false],
    ['sh', 'scripts/tool.sh.md', false],
    // yaml — compose excluded, lockfiles excluded
    ['yaml', 'config.yaml', true],
    ['yaml', 'config.yml', true],
    ['yaml', 'compose.yaml', false],
    ['yaml', 'docker-compose.yml', false],
    ['yaml', 'my-compose-file.yaml', false],
    ['yaml', 'pnpm-lock.yaml', false],
    ['yaml', 'pnpm-workspace.yaml', false],
    ['yaml', 'mise.lock', false],
    ['yaml', 'sub/pnpm-lock.yaml', true],
    // compose — only *compose* YAML
    ['compose', 'compose.yaml', true],
    ['compose', 'docker-compose.yml', true],
    ['compose', 'config.yaml', false],
    ['compose', 'config.yml', false],
    // containerfile — case of the first letter, any suffix
    ['containerfile', 'Containerfile', true],
    ['containerfile', 'containerfile', true],
    ['containerfile', 'Dockerfile', true],
    ['containerfile', 'dockerfile', true],
    ['containerfile', 'Containerfile.dev', true],
    ['containerfile', 'Dockerfile.prod', true],
    ['containerfile', 'myContainerfile', false],
    ['containerfile', 'foo.txt', false],
    // md — prompts templates excluded only under a parent directory
    ['md', 'README.md', true],
    ['md', 'docs/guide.md', true],
    ['md', 'prompts/notes.md', true],
    ['md', 'a/prompts/notes.md', false],
    ['md', 'a/prompts/sub/notes.md', false],
    ['md', 'README.MD', false],
    // unknown kind never matches
    ['python', 'src/app.py', false],
    ['', 'src/app.ts', false],
  ];
  for (const [kind, path, expected] of cases) {
    it(`lintKindMatches('${kind}', '${path}') = ${expected}`, () => {
      assert.equal(lintKindMatches(kind, path), expected, `kind=${kind} path=${path}`);
    });
  }
});

describe('lint-lib — parseGitFileList', () => {
  it('deduplicates and sorts the paths', () => {
    assert.deepEqual(
      parseGitFileList('b.ts\na.ts\nb.ts\n', () => true),
      ['a.ts', 'b.ts'],
    );
  });

  it('ignores blank lines', () => {
    assert.deepEqual(
      parseGitFileList('a.ts\n\nb.ts\n', () => true),
      ['a.ts', 'b.ts'],
    );
  });

  it('excludes files absent from disk (deleted but still indexed)', () => {
    assert.deepEqual(
      parseGitFileList('gone.ts\nkeep.ts\n', (p) => p === 'keep.ts'),
      ['keep.ts'],
    );
  });

  it('returns an empty list for empty git output', () => {
    assert.deepEqual(
      parseGitFileList('', () => true),
      [],
    );
  });

  it('defaults to the real fs.existsSync', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'lint-lib-'));
    const previous = process.cwd();
    try {
      fs.writeFileSync(join(dir, 'keep.ts'), '');
      process.chdir(dir);
      assert.deepEqual(parseGitFileList('gone.ts\nkeep.ts\n'), ['keep.ts']);
    } finally {
      process.chdir(previous);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('lint-lib — lintListFiles', () => {
  function fakeGit(outputs: Record<string, string>, calls: string[][] = []): RunGit {
    return (args) => {
      calls.push(args);
      const key = args.join(' ');
      if (!(key in outputs)) throw new Error(`unexpected git args: ${key}`);
      return { stdout: outputs[key] ?? '' };
    };
  }

  it("'all' lists tracked + untracked files, filtered by kind and on-disk presence", () => {
    const git = fakeGit({
      'ls-files --cached --others --exclude-standard': 'src/b.ts\nsrc/a.ts\nsrc/c.yaml\ngone.ts\n',
    });
    assert.deepEqual(
      lintListFiles('js', 'all', git, (p) => p !== 'gone.ts'),
      ['src/a.ts', 'src/b.ts'],
    );
  });

  it("'--changed' is the union of diff and untracked, deduplicated and sorted", () => {
    const calls: string[][] = [];
    const git = fakeGit(
      {
        'diff --name-only HEAD --diff-filter=ACMR': 'b.ts\na.ts\n',
        'ls-files --others --exclude-standard': 'a.ts\nc.ts\n',
      },
      calls,
    );
    assert.deepEqual(
      lintListFiles('js', '--changed', git, () => true),
      ['a.ts', 'b.ts', 'c.ts'],
    );
    assert.deepEqual(calls, [
      ['diff', '--name-only', 'HEAD', '--diff-filter=ACMR'],
      ['ls-files', '--others', '--exclude-standard'],
    ]);
  });

  it("'--changed' excludes deleted files absent from disk", () => {
    const git = fakeGit({
      'diff --name-only HEAD --diff-filter=ACMR': 'gone.ts\nkeep.md\n',
      'ls-files --others --exclude-standard': 'keep.ts\n',
    });
    assert.deepEqual(
      lintListFiles('js', '--changed', git, (p) => p !== 'gone.ts'),
      ['keep.ts'],
    );
  });

  it('splitUsageFiles splits on whitespace and drops empties (shell read -a)', () => {
    assert.deepEqual(splitUsageFiles('a.ts b.ts'), ['a.ts', 'b.ts']);
    assert.deepEqual(splitUsageFiles('  a.ts   b.ts  '), ['a.ts', 'b.ts']);
    assert.deepEqual(splitUsageFiles(''), []);
    assert.deepEqual(splitUsageFiles(undefined), []);
  });

  it('resolveLintFiles returns the explicit files verbatim, without git', () => {
    const git: RunGit = () => {
      throw new Error('git must not run when files are explicit');
    };
    assert.deepEqual(resolveLintFiles('js', ['x.ts', 'y.ts'], true, git), ['x.ts', 'y.ts']);
  });

  it('resolveLintFiles falls back to the git list (all or changed)', () => {
    const git = fakeGit({
      'ls-files --cached --others --exclude-standard': 'a.ts\nb.yaml\n',
      'diff --name-only HEAD --diff-filter=ACMR': 'a.ts\n',
      'ls-files --others --exclude-standard': '',
    });
    assert.deepEqual(
      resolveLintFiles('js', [], false, git, () => true),
      ['a.ts'],
    );
    assert.deepEqual(
      resolveLintFiles('js', [], true, git, () => true),
      ['a.ts'],
    );
  });

  it("'--changed' for yaml excludes compose files", () => {
    const git = fakeGit({
      'diff --name-only HEAD --diff-filter=ACMR': 'compose.yaml\napp.yaml\n',
      'ls-files --others --exclude-standard': '',
    });
    assert.deepEqual(
      lintListFiles('yaml', '--changed', git, () => true),
      ['app.yaml'],
    );
  });
});
