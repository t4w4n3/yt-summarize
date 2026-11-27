// YAML lint — TypeScript port of .mise/tasks/lint-yaml.sh.
// Runs `yamllint -s` (strict: warnings fail) over the YAML files.
import { spawnSync } from 'node:child_process';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

export interface LintYamlDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  runYamllint: (args: string[]) => number;
  print: (line: string) => void;
}

/** The yamllint arguments (shell: -s + files). */
export function lintYamlArgs(files: string[]): string[] {
  return ['-s', ...files];
}

/** Runs yamllint; returns its exit code (the OK line only on success). */
export function runLintYaml(usageFiles: string[], changed: boolean, deps: LintYamlDeps): number {
  const files = usageFiles.length > 0 ? usageFiles : deps.listFiles('yaml', changed ? '--changed' : 'all');
  if (files.length === 0) {
    deps.print('no YAML files');
    return 0;
  }
  const status = deps.runYamllint(lintYamlArgs(files));
  if (status !== 0) return status;
  deps.print(`yaml lint OK (${files.length} file(s))`);
  return 0;
}

/** Real deps for the mise task (git listing + yamllint subprocess). */
export function createDefaultDeps(root: string): LintYamlDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    runYamllint: (args) => spawnSync('yamllint', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
