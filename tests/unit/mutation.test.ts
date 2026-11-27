/**
 * Unit tests — scripts/mutation.ts (mutation entry, phase 5).
 *
 * Category: unit — the flag-to-scope selection and the exit-code
 * propagation with a stubbed exec. The real Stryker run stays manual
 * (`mise run mutation`, slow and token-free but minutes long).
 *
 * Why these exist: the flags pick very different scopes (a few minutes
 * for the domain POC, several for --all) — a swapped priority would
 * silently burn minutes or mutate the wrong layer, and a swallowed exit
 * code would report a red Stryker run as green.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MutationDeps, type MutationFlags, runMutation, selectMutation } from '../../scripts/mutation.ts';

const NO_FLAGS: MutationFlags = { all: false, shared: false, worker: false, dry: false };

describe('mutation — selectMutation', () => {
  it('defaults to the domain POC via pnpm run mutation', () => {
    assert.deepEqual(selectMutation(NO_FLAGS), {
      lines: [
        '→ mutation: domain POC (src/domain/** + tests/unit/transcription-policy.test.ts)',
        '  use --all for full src/, --dry for dry-run',
      ],
      command: 'pnpm',
      args: ['run', 'mutation'],
    });
  });

  it('maps --all to the full src/ mutate glob via npx stryker', () => {
    assert.deepEqual(selectMutation({ ...NO_FLAGS, all: true }), {
      lines: ['→ mutation: domain+shared+infrastructure (unit+integration)'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/domain/**/*.ts,src/shared/**/*.ts,src/infrastructure/**/*.ts'],
    });
  });

  it('maps --shared and --worker to their single-layer globs', () => {
    assert.deepEqual(selectMutation({ ...NO_FLAGS, shared: true }), {
      lines: ['→ mutation: src/shared/**'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/shared/**/*.ts'],
    });
    assert.deepEqual(selectMutation({ ...NO_FLAGS, worker: true }), {
      lines: ['→ mutation: src/infrastructure/**'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/infrastructure/**/*.ts'],
    });
  });

  it('maps --dry to the pnpm dry-run script', () => {
    assert.deepEqual(selectMutation({ ...NO_FLAGS, dry: true }), {
      lines: ['→ mutation: dry run (domain POC, no mutants)'],
      command: 'pnpm',
      args: ['run', 'mutation:dry'],
    });
  });

  it('applies the shell priority all > shared > worker > dry', () => {
    assert.equal(
      selectMutation({ all: true, shared: true, worker: true, dry: true }).lines[0],
      '→ mutation: domain+shared+infrastructure (unit+integration)',
    );
    assert.equal(
      selectMutation({ all: false, shared: true, worker: true, dry: true }).lines[0],
      '→ mutation: src/shared/**',
    );
    assert.equal(
      selectMutation({ all: false, shared: false, worker: true, dry: true }).lines[0],
      '→ mutation: src/infrastructure/**',
    );
  });
});

describe('mutation — runMutation', () => {
  function stubDeps(status: number): { deps: MutationDeps; calls: string[]; out: string[] } {
    const calls: string[] = [];
    const out: string[] = [];
    const deps: MutationDeps = {
      exec: (command, args) => {
        calls.push(`${command} ${args.join(' ')}`);
        return status;
      },
      print: (line) => out.push(line),
    };
    return { deps, calls, out };
  }

  it('prints the scope lines and propagates the child exit code', () => {
    const s = stubDeps(2);
    const status = runMutation({ ...NO_FLAGS, shared: true }, s.deps);
    assert.equal(status, 2, `the Stryker exit code must propagate, got ${status}`);
    assert.deepEqual(s.out, ['→ mutation: src/shared/**']);
    assert.deepEqual(s.calls, ['npx stryker run --mutate src/shared/**/*.ts']);
  });

  it('returns 0 when the child succeeds', () => {
    const s = stubDeps(0);
    assert.equal(runMutation(NO_FLAGS, s.deps), 0);
    assert.deepEqual(s.out, [
      '→ mutation: domain POC (src/domain/** + tests/unit/transcription-policy.test.ts)',
      '  use --all for full src/, --dry for dry-run',
    ]);
  });
});
