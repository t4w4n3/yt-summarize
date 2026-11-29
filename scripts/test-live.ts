// Live tests — TypeScript port of .mise/tasks/test-live.sh.
// Runs `pnpm run test:live` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface TestLiveDeps {
  runPnpm: (script: string) => number;
}

/** Runs the live tests and returns its exit code. */
export function runTestLive(deps: TestLiveDeps): number {
  return deps.runPnpm('test:live');
}

/** Real deps for the mise task (pnpm subprocess). */
export function createDefaultDeps(root: string): TestLiveDeps {
  return {
    runPnpm: (script) => spawnSync('pnpm', ['run', script], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
