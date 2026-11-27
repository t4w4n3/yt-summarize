/**
 * Unit tests — scripts/lint-compose.ts (compose lint, phase 6).
 *
 * Category: unit — path resolution, loop order and verdict with
 * stubbed deps. The real podman-compose run stays manual
 * (`mise run lint-compose`).
 *
 * Why these exist: podman-compose resolves -f itself, so a relative
 * path must be anchored at the project root — and an absolute path
 * must not be mangled by prepending the root again. The first failing
 * file must stop the loop (shell set -e).
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LintComposeDeps, resolveComposePath, runLintCompose } from '../../scripts/lint-compose.ts';

interface Stub {
  deps: LintComposeDeps;
  calls: string[];
  validated: string[][];
  out: string[];
  validateStatus: number;
  listed: string[];
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const validated: string[][] = [];
  const out: string[] = [];
  const holder = { validateStatus: 0, listed: [] as string[] };
  const deps: LintComposeDeps = {
    listFiles: (kind, mode) => {
      calls.push(`list ${kind} ${mode}`);
      return holder.listed;
    },
    validate: (absPath) => {
      validated.push([absPath]);
      return holder.validateStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    validated,
    out,
    get validateStatus() {
      return holder.validateStatus;
    },
    set validateStatus(value: number) {
      holder.validateStatus = value;
    },
    get listed() {
      return holder.listed;
    },
    set listed(value: string[]) {
      holder.listed = value;
    },
  };
}

describe('lint-compose — resolveComposePath', () => {
  it('anchors a relative path at the project root', () => {
    assert.equal(resolveComposePath('/repo', 'compose.yaml'), '/repo/compose.yaml');
    assert.equal(resolveComposePath('/repo', 'e2e/compose.e2e.yaml'), '/repo/e2e/compose.e2e.yaml');
  });

  it('keeps an absolute path absolute (no double root)', () => {
    assert.equal(resolveComposePath('/repo', '/other/compose.yaml'), '/other/compose.yaml');
  });
});

describe('lint-compose — runLintCompose', () => {
  it('validates every tracked compose file with absolute paths and prints OK', () => {
    const s = stubDeps();
    s.listed = ['compose.yaml', 'e2e/compose.e2e.yaml'];
    assert.equal(runLintCompose('/repo', [], false, s.deps), 0);
    assert.deepEqual(s.calls, ['list compose all']);
    assert.deepEqual(s.validated, [['/repo/compose.yaml'], ['/repo/e2e/compose.e2e.yaml']]);
    assert.deepEqual(s.out, [
      'validating compose.yaml:',
      'validating e2e/compose.e2e.yaml:',
      'compose lint OK (2 file(s))',
    ]);
  });

  it('lists only changed compose files with --changed', () => {
    const s = stubDeps();
    s.listed = ['compose.yaml'];
    runLintCompose('/repo', [], true, s.deps);
    assert.deepEqual(s.calls, ['list compose --changed']);
  });

  it('prefers explicit files and keeps absolute ones absolute', () => {
    const s = stubDeps();
    const status = runLintCompose('/repo', ['/other/compose.yaml'], false, s.deps);
    assert.equal(status, 0);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.validated, [['/other/compose.yaml']]);
  });

  it('is a no-op when no compose files are found', () => {
    const s = stubDeps();
    s.listed = [];
    assert.equal(runLintCompose('/repo', [], false, s.deps), 0);
    assert.deepEqual(s.out, ['no compose files']);
    assert.deepEqual(s.validated, [], 'podman-compose must not run with zero files');
  });

  it('stops at the first failing file and propagates its exit code', () => {
    const s = stubDeps();
    s.listed = ['compose.yaml', 'e2e/compose.e2e.yaml'];
    s.validateStatus = 1;
    assert.equal(runLintCompose('/repo', [], false, s.deps), 1, 'a config failure must propagate (shell set -e)');
    assert.deepEqual(s.validated, [['/repo/compose.yaml']], 'the second file must not be validated after a failure');
    assert.deepEqual(s.out, ['validating compose.yaml:'], 'the OK line must not print after a failure');
  });
});
