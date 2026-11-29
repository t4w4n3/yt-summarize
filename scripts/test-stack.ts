// Stack e2e specs — TypeScript port of .mise/tasks/test-stack.sh.
// Runs `pnpm run test:e2e:stack` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface TestStackDeps {
  runPnpm: (script: string) => number;
}

/** Runs the stack specs and returns its exit code. */
export function runTestStack(deps: TestStackDeps): number {
  return deps.runPnpm('test:e2e:stack');
}

/** Real deps for the mise task (pnpm subprocess). */
export function createDefaultDeps(root: string): TestStackDeps {
  return {
    runPnpm: (script) => spawnSync('pnpm', ['run', script], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
