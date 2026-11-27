// Compose lint — TypeScript port of .mise/tasks/lint-compose.sh.
// Validates every compose file with `podman-compose config`.
import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

export interface LintComposeDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  validate: (absPath: string) => number;
  print: (line: string) => void;
}

/**
 * Resolves a compose file path for podman-compose, which resolves -f
 * relative to its own cwd. Relative paths anchor at the project root;
 * an absolute path stays absolute (the shell `$ROOT/$f` concatenation
 * broke absolute paths into `$ROOT//abs/path`).
 */
export function resolveComposePath(root: string, file: string): string {
  return isAbsolute(file) ? file : join(root, file);
}

/** Validates each compose file; returns the first failure's exit code. */
export function runLintCompose(root: string, usageFiles: string[], changed: boolean, deps: LintComposeDeps): number {
  const files = usageFiles.length > 0 ? usageFiles : deps.listFiles('compose', changed ? '--changed' : 'all');
  if (files.length === 0) {
    deps.print('no compose files');
    return 0;
  }
  for (const file of files) {
    deps.print(`validating ${file}:`);
    const status = deps.validate(resolveComposePath(root, file));
    if (status !== 0) return status;
  }
  deps.print(`compose lint OK (${files.length} file(s))`);
  return 0;
}

/** Real deps for the mise task (git listing + podman-compose subprocess). */
export function createDefaultDeps(root: string): LintComposeDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    validate: (absPath) =>
      spawnSync('podman-compose', ['--in-pod', '1', '-f', absPath, 'config'], {
        cwd: root,
        stdio: ['ignore', 'ignore', 'inherit'],
      }).status ?? 1,
    print: (line) => console.log(line),
  };
}
