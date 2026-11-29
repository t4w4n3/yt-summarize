// Full hermetic gate — TypeScript port of .mise/tasks/test.sh.
// Runs `pnpm run test` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface TestDeps {
  runPnpm: (script: string) => number;
}

/** Runs the hermetic gate and returns its exit code. */
export function runTest(deps: TestDeps): number {
  return deps.runPnpm('test');
}

/** Real deps for the mise task (pnpm subprocess). */
export function createDefaultDeps(root: string): TestDeps {
  return {
    runPnpm: (script) => spawnSync('pnpm', ['run', script], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
