/**
 * Unit tests — scripts/lint-yaml.ts (YAML lint, phase 6).
 *
 * Category: unit — file selection, args and verdict with stubbed deps.
 * The real yamllint run stays manual (`mise run lint-yaml`).
 *
 * Why these exist: strict mode (-s) must reach yamllint, compose files
 * must stay excluded (they belong to lint-compose), and an empty tree
 * must be a no-op rather than a yamllint run with no files.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LintYamlDeps, lintYamlArgs, runLintYaml } from '../../scripts/lint-yaml.ts';

interface Stub {
  deps: LintYamlDeps;
  calls: string[];
  yamllintArgs: string[][];
  out: string[];
  yamllintStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const yamllintArgs: string[][] = [];
  const out: string[] = [];
  const holder = { yamllintStatus: 0, listed: [] as string[] };
  const deps: LintYamlDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    runYamllint: (args) => {
      yamllintArgs.push(args);
      return holder.yamllintStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    yamllintArgs,
    out,
    get yamllintStatus() {
      return holder.yamllintStatus;
    },
    set yamllintStatus(value: number) {
      holder.yamllintStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-yaml — lintYamlArgs', () => {
  it('runs yamllint in strict mode over the files', () => {
    assert.deepEqual(lintYamlArgs(['a.yaml', 'b.yml']), ['-s', 'a.yaml', 'b.yml']);
  });
});

describe('lint-yaml — runLintYaml', () => {
  it('lints every tracked YAML file and prints the OK line', () => {
    const s = stubDeps();
    s.listed = ['a.yaml', 'b.yml'];
    assert.equal(runLintYaml([], false, s.deps), 0);
    assert.deepEqual(s.calls, ['list yaml all']);
    assert.deepEqual(s.yamllintArgs, [['-s', 'a.yaml', 'b.yml']]);
    assert.deepEqual(s.out, ['yaml lint OK (2 file(s))']);
  });

  it('lists only changed YAML files with --changed', () => {
    const s = stubDeps();
    s.listed = ['a.yaml'];
    runLintYaml([], true, s.deps);
    assert.deepEqual(s.calls, ['list yaml --changed']);
  });

  it('prefers explicit files over the git list', () => {
    const s = stubDeps();
    runLintYaml(['x.yaml'], false, s.deps);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.yamllintArgs, [['-s', 'x.yaml']]);
  });

  it('is a no-op when no YAML files are found', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintYaml([], false, s.deps), 0);
    assert.deepEqual(s.out, ['no YAML files']);
    assert.deepEqual(s.yamllintArgs, [], 'yamllint must not run with zero files');
  });

  it('propagates a yamllint failure without printing OK', () => {
    const s = stubDeps();
    s.listed = ['a.yaml'];
    s.yamllintStatus = 1;
    assert.equal(runLintYaml([], false, s.deps), 1, 'a yamllint failure must propagate (shell set -e)');
    assert.deepEqual(s.out, [], 'the OK line must not print after a failure');
  });
});
