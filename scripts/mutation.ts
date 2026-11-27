// Mutation testing entry — TypeScript port of .mise/tasks/mutation.sh.
// Picks the Stryker scope from the mise flags (all > shared > worker >
// dry > default) and runs it, propagating the exit code (shell `exec`).
// NOTE: the shell `exec` replaces the process, so its EXIT trap (metrics)
// never ran — this port records no metrics either, like the shell.
import { spawnSync } from 'node:child_process';

export interface MutationFlags {
  all: boolean;
  shared: boolean;
  worker: boolean;
  dry: boolean;
}

export interface MutationSelection {
  lines: string[];
  command: string;
  args: string[];
}

/** The Stryker invocation for the given flags (shell if/elif chain). */
export function selectMutation(flags: MutationFlags): MutationSelection {
  if (flags.all) {
    return {
      lines: ['→ mutation: domain+shared+infrastructure (unit+integration)'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/domain/**/*.ts,src/shared/**/*.ts,src/infrastructure/**/*.ts'],
    };
  }
  if (flags.shared) {
    return {
      lines: ['→ mutation: src/shared/**'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/shared/**/*.ts'],
    };
  }
  if (flags.worker) {
    return {
      lines: ['→ mutation: src/infrastructure/**'],
      command: 'npx',
      args: ['stryker', 'run', '--mutate', 'src/infrastructure/**/*.ts'],
    };
  }
  if (flags.dry) {
    return {
      lines: ['→ mutation: dry run (domain POC, no mutants)'],
      command: 'pnpm',
      args: ['run', 'mutation:dry'],
    };
  }
  return {
    lines: [
      '→ mutation: domain POC (src/domain/** + tests/unit/transcription-policy.test.ts)',
      '  use --all for full src/, --dry for dry-run',
    ],
    command: 'pnpm',
    args: ['run', 'mutation'],
  };
}

export interface MutationDeps {
  exec: (command: string, args: string[]) => number;
  print: (line: string) => void;
}

/** Prints the scope line(s) and runs the selection; returns its exit code. */
export function runMutation(flags: MutationFlags, deps: MutationDeps): number {
  const selection = selectMutation(flags);
  for (const line of selection.lines) deps.print(line);
  return deps.exec(selection.command, selection.args);
}

/** Real deps for the mise task (the child replaces the shell's exec). */
export function createDefaultDeps(root: string): MutationDeps {
  return {
    exec: (command, args) => spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
