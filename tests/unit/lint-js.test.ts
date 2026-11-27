/**
 * Unit tests — scripts/lint-js.ts (Biome lint, phase 6).
 *
 * Category: unit — target selection and biome args with stubbed deps.
 * The real biome run stays manual (`mise run lint-js`).
 *
 * Why these exist: --fix must reach biome as --write, --changed must
 * lint only uncommitted JS/TS/JSON, and a changed tree with no JS
 * files must be a no-op (exit 0), not a biome run over the repo.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LintJsDeps, lintJsArgs, runLintJs } from '../../scripts/lint-js.ts';

interface Stub {
  deps: LintJsDeps;
  calls: string[];
  biomeArgs: string[][];
  out: string[];
  biomeStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const biomeArgs: string[][] = [];
  const out: string[] = [];
  const holder = { biomeStatus: 0, listed: [] as string[] };
  const deps: LintJsDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    runBiome: (args) => {
      biomeArgs.push(args);
      return holder.biomeStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    biomeArgs,
    out,
    get biomeStatus() {
      return holder.biomeStatus;
    },
    set biomeStatus(value: number) {
      holder.biomeStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-js — lintJsArgs', () => {
  it('checks with --error-on-warnings and forwards --write only with --fix', () => {
    assert.deepEqual(lintJsArgs({ fix: false, changed: false }, ['.']), ['check', '--error-on-warnings', '.']);
    assert.deepEqual(lintJsArgs({ fix: true, changed: false }, ['a.ts']), [
      'check',
      '--error-on-warnings',
      '--write',
      'a.ts',
    ]);
  });
});

describe('lint-js — runLintJs', () => {
  it('lints the whole repo by default, without listing git files', () => {
    const s = stubDeps();
    assert.equal(runLintJs({ fix: false, changed: false }, [], s.deps), 0);
    assert.deepEqual(s.biomeArgs, [['check', '--error-on-warnings', '.']]);
    assert.deepEqual(s.calls, []);
  });

  it('prefers explicit files over --changed (git not listed)', () => {
    const s = stubDeps();
    runLintJs({ fix: false, changed: true }, ['x.ts', 'y.ts'], s.deps);
    assert.deepEqual(s.biomeArgs, [['check', '--error-on-warnings', 'x.ts', 'y.ts']]);
    assert.deepEqual(s.calls, []);
  });

  it('lists only changed JS files with --changed', () => {
    const s = stubDeps();
    s.listed = ['a.ts', 'b.json'];
    runLintJs({ fix: true, changed: true }, [], s.deps);
    assert.deepEqual(s.calls, ['list js --changed']);
    assert.deepEqual(s.biomeArgs, [['check', '--error-on-warnings', '--write', 'a.ts', 'b.json']]);
  });

  it('is a no-op when --changed finds no JS files', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintJs({ fix: false, changed: true }, [], s.deps), 0);
    assert.deepEqual(s.out, ['no JS/TS/JSON files']);
    assert.deepEqual(s.biomeArgs, [], 'biome must not run with zero targets');
  });

  it('propagates the biome exit code', () => {
    const s = stubDeps();
    s.biomeStatus = 1;
    assert.equal(runLintJs({ fix: false, changed: false }, [], s.deps), 1, 'a biome failure must propagate');
  });
});
