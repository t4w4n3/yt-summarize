// Typecheck lint — TypeScript port of .mise/tasks/lint-types.sh.
// Runs tsc --noEmit over the whole project (the [files] arg is accepted
// for symmetry but typechecking is always whole-project, like the shell).
import { spawnSync } from 'node:child_process';

export interface LintTypesDeps {
  runTypecheck: () => number;
  print: (line: string) => void;
}

/** Runs the typecheck; returns its exit code (the OK line only on success). */
export function runLintTypes(deps: LintTypesDeps): number {
  const status = deps.runTypecheck();
  if (status !== 0) return status;
  deps.print('typecheck OK');
  return 0;
}

/** Real deps for the mise task (pnpm subprocess). */
export function createDefaultDeps(root: string): LintTypesDeps {
  return {
    runTypecheck: () => spawnSync('pnpm', ['run', 'typecheck'], { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
