// Markdown lint — TypeScript port of .mise/tasks/lint-md.sh.
// Runs markdownlint (config .markdownlint.yaml) over the Markdown files.
import { spawnSync } from 'node:child_process';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

export interface LintMdDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  runMarkdownlint: (args: string[]) => number;
  print: (line: string) => void;
}

/** The markdownlint arguments (shell: --config .markdownlint.yaml + files). */
export function lintMdArgs(files: string[]): string[] {
  return ['exec', 'markdownlint', '--config', '.markdownlint.yaml', ...files];
}

/** Runs markdownlint; returns its exit code (the OK line only on success). */
export function runLintMd(usageFiles: string[], changed: boolean, deps: LintMdDeps): number {
  const files = usageFiles.length > 0 ? usageFiles : deps.listFiles('md', changed ? '--changed' : 'all');
  if (files.length === 0) {
    deps.print('no Markdown files');
    return 0;
  }
  const status = deps.runMarkdownlint(lintMdArgs(files));
  if (status !== 0) return status;
  deps.print(`markdown lint OK (${files.length} file(s))`);
  return 0;
}

/** Real deps for the mise task (git listing + pnpm/markdownlint subprocess). */
export function createDefaultDeps(root: string): LintMdDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    runMarkdownlint: (args) => spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
