// Full gate — TypeScript port of .mise/tasks/check.sh.
// Runs doctor + lint + test + security + security-images through mise,
// collecting the statuses so one failing step does not stop the others.
import { spawnSync } from 'node:child_process';

export const CHECK_TASKS = ['doctor', 'lint', 'test', 'security', 'security-images'] as const;

export interface CheckDeps {
  run: (task: string) => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/** Runs every gate task; returns 1 when any failed, 0 when all passed. */
export function runCheck(deps: CheckDeps): number {
  let status = 0;
  for (const task of CHECK_TASKS) {
    deps.print(`── mise run ${task}`);
    if (deps.run(task) !== 0) status = 1;
  }
  if (status !== 0) {
    deps.printErr('check FAILED (see output above)');
    return 1;
  }
  deps.print('all checks passed (doctor, lint, test, security, security-images)');
  return 0;
}

/** Real deps for the mise task (sub-tasks as subprocesses). */
export function createDefaultDeps(root: string): CheckDeps {
  return {
    run: (task) => spawnSync('mise', ['run', task], { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
