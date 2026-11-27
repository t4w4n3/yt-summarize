// Lint gate — TypeScript port of .mise/tasks/lint.sh.
// Runs every linter through mise, forwarding --fix/--changed and
// collecting the statuses; --fail-fast stops after the first failure.
// The lint-* split is load-bearing (AGENTS.md): never merge two linters.
import { spawnSync } from 'node:child_process';

export const LINT_TASKS = [
  'lint-types',
  'lint-js',
  'lint-shell',
  'lint-yaml',
  'lint-md',
  'lint-containerfile',
  'lint-compose',
] as const;

export interface LintFlags {
  fix: boolean;
  changed: boolean;
  failFast: boolean;
}

export interface LintDeps {
  run: (task: string, args: string[]) => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/** The forwarded args (shell ARGS array). */
export function lintArgs(flags: LintFlags): string[] {
  const args: string[] = [];
  if (flags.fix) args.push('--fix');
  if (flags.changed) args.push('--changed');
  return args;
}

/** Runs every linter; returns 1 when any failed, 0 when all passed. */
export function runLint(flags: LintFlags, deps: LintDeps): number {
  const args = lintArgs(flags);
  let status = 0;
  for (const task of LINT_TASKS) {
    // Shell `echo "── mise run $task ${ARGS[*]:-}"`: the header keeps a
    // trailing space when no args are forwarded.
    deps.print(`── mise run ${task} ${args.join(' ')}`);
    if (deps.run(task, args) !== 0) {
      status = 1;
      if (flags.failFast) {
        deps.printErr(`fail-fast: stopping after '${task}' failed`);
        break;
      }
    }
  }
  if (status !== 0) {
    deps.printErr('lint FAILED (see output above)');
    return 1;
  }
  deps.print('all linters passed');
  return 0;
}

/** Real deps for the mise task (sub-tasks as subprocesses). */
export function createDefaultDeps(root: string): LintDeps {
  return {
    run: (task, args) => spawnSync('mise', ['run', task, ...args], { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
