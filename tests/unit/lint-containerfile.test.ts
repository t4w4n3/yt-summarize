/**
 * Unit tests — scripts/lint-containerfile.ts (hadolint, phase 6).
 *
 * Category: unit — file selection, args and verdict with stubbed deps.
 * The real hadolint run stays manual (`mise run lint-containerfile`).
 *
 * Why these exist: the style-threshold config lives in .hadolint.yaml,
 * so hadolint must receive exactly the Containerfile/Dockerfile list —
 * a dropped file would ship an unlinted image definition.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type LintContainerfileDeps,
  lintContainerfileArgs,
  runLintContainerfile,
} from '../../scripts/lint-containerfile.ts';

interface Stub {
  deps: LintContainerfileDeps;
  calls: string[];
  hadolintArgs: string[][];
  out: string[];
  hadolintStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const hadolintArgs: string[][] = [];
  const out: string[] = [];
  const holder = { hadolintStatus: 0, listed: [] as string[] };
  const deps: LintContainerfileDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    runHadolint: (args) => {
      hadolintArgs.push(args);
      return holder.hadolintStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    hadolintArgs,
    out,
    get hadolintStatus() {
      return holder.hadolintStatus;
    },
    set hadolintStatus(value: number) {
      holder.hadolintStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-containerfile — lintContainerfileArgs', () => {
  it('passes exactly the files to hadolint (config comes from .hadolint.yaml)', () => {
    assert.deepEqual(lintContainerfileArgs(['image/Dockerfile']), ['image/Dockerfile']);
  });
});

describe('lint-containerfile — runLintContainerfile', () => {
  it('lints every tracked Containerfile/Dockerfile and prints the OK line', () => {
    const s = stubDeps();
    s.listed = ['image/Dockerfile'];
    assert.equal(runLintContainerfile([], false, s.deps), 0);
    assert.deepEqual(s.calls, ['list containerfile all']);
    assert.deepEqual(s.hadolintArgs, [['image/Dockerfile']]);
    assert.deepEqual(s.out, ['containerfile lint OK (1 file(s))']);
  });

  it('lists only changed Containerfiles with --changed', () => {
    const s = stubDeps();
    s.listed = ['image/Dockerfile'];
    runLintContainerfile([], true, s.deps);
    assert.deepEqual(s.calls, ['list containerfile --changed']);
  });

  it('prefers explicit files over the git list', () => {
    const s = stubDeps();
    runLintContainerfile(['Containerfile'], false, s.deps);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.hadolintArgs, [['Containerfile']]);
  });

  it('is a no-op when no Containerfiles are found', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintContainerfile([], false, s.deps), 0);
    assert.deepEqual(s.out, ['no Containerfiles/Dockerfiles']);
    assert.deepEqual(s.hadolintArgs, [], 'hadolint must not run with zero files');
  });

  it('propagates a hadolint failure without printing OK', () => {
    const s = stubDeps();
    s.listed = ['image/Dockerfile'];
    s.hadolintStatus = 1;
    assert.equal(runLintContainerfile([], false, s.deps), 1, 'a hadolint failure must propagate (shell set -e)');
    assert.deepEqual(s.out, [], 'the OK line must not print after a failure');
  });
});
