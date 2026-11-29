// UI e2e specs — TypeScript port of .mise/tasks/test-ui.sh.
// Runs `pnpm run test:e2e:ui` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface TestUiDeps {
  runPnpm: (script: string) => number;
}

/** Runs the UI specs and returns its exit code. */
export function runTestUi(deps: TestUiDeps): number {
  return deps.runPnpm('test:e2e:ui');
}

/** Real deps for the mise task (pnpm subprocess). */
export function createDefaultDeps(root: string): TestUiDeps {
  return {
    runPnpm: (script) => spawnSync('pnpm', ['run', script], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
