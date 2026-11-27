// Coverage entry — TypeScript port of .mise/tasks/coverage.sh.
// Thin wrapper: forwards every argument to `pnpm run coverage` and
// propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface CoverageDeps {
  run: (command: string, args: string[]) => number;
}

/** Runs `pnpm run coverage` with the task argv; returns its exit code. */
export function runCoverage(argv: string[], deps: CoverageDeps): number {
  return deps.run('pnpm', ['run', 'coverage', ...argv]);
}

/** Real deps for the mise task (coverage as a subprocess). */
export function createDefaultDeps(root: string): CoverageDeps {
  return {
    run: (command, args) => spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
