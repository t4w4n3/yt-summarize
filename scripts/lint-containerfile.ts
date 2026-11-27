// Containerfile lint — TypeScript port of .mise/tasks/lint-containerfile.sh.
// Runs hadolint (failure-threshold: style via .hadolint.yaml) over the
// Containerfiles/Dockerfiles.
import { spawnSync } from 'node:child_process';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

export interface LintContainerfileDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  runHadolint: (args: string[]) => number;
  print: (line: string) => void;
}

/** The hadolint arguments (shell: hadolint + files). */
export function lintContainerfileArgs(files: string[]): string[] {
  return [...files];
}

/** Runs hadolint; returns its exit code (the OK line only on success). */
export function runLintContainerfile(usageFiles: string[], changed: boolean, deps: LintContainerfileDeps): number {
  const files = usageFiles.length > 0 ? usageFiles : deps.listFiles('containerfile', changed ? '--changed' : 'all');
  if (files.length === 0) {
    deps.print('no Containerfiles/Dockerfiles');
    return 0;
  }
  const status = deps.runHadolint(lintContainerfileArgs(files));
  if (status !== 0) return status;
  deps.print(`containerfile lint OK (${files.length} file(s))`);
  return 0;
}

/** Real deps for the mise task (git listing + hadolint subprocess). */
export function createDefaultDeps(root: string): LintContainerfileDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    runHadolint: (args) => spawnSync('hadolint', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
