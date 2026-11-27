// Shell lint — TypeScript port of .mise/tasks/lint-shell.sh.
// Runs shellcheck (severity=style, all optional checks minus the repo
// exclusions) then shfmt formatting check over the shell scripts.
import { spawnSync } from 'node:child_process';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

/**
 * Optional shellcheck checks excluded to match this repo's conventions
 * (shell comment in lint-shell.sh): bare "$var" braces, POSIX [ ],
 * masked returns / || in control flow, mise-injected usage_* vars,
 * dynamically-sourced helpers. Kept while any shell remains.
 */
export const SHELLCHECK_EXCLUDES = 'SC2250,SC2292,SC2312,SC2310,SC2154,SC1091';

export const SHFMT_FLAGS = ['-i', '2', '-ci', '-bn'] as const;

export interface LintShellFlags {
  fix: boolean;
  changed: boolean;
}

export interface LintShellDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  runShellcheck: (args: string[]) => number;
  runShfmt: (args: string[]) => number;
  print: (line: string) => void;
}

/** The shellcheck arguments (shell: severity + enables + exclusions + files). */
export function lintShellcheckArgs(files: string[]): string[] {
  return ['--severity=style', '--external-sources', '--enable=all', '-e', SHELLCHECK_EXCLUDES, ...files];
}

/** The shfmt arguments (-w with --fix, -d otherwise). */
export function lintShfmtArgs(flags: LintShellFlags, files: string[]): string[] {
  return [...SHFMT_FLAGS, flags.fix ? '-w' : '-d', ...files];
}

/** Runs shellcheck then shfmt; returns the first failure's exit code. */
export function runLintShell(flags: LintShellFlags, usageFiles: string[], deps: LintShellDeps): number {
  const files = usageFiles.length > 0 ? usageFiles : deps.listFiles('sh', flags.changed ? '--changed' : 'all');
  if (files.length === 0) {
    deps.print('no shell scripts');
    return 0;
  }
  deps.print('── shellcheck --severity=style --enable=all');
  const shellcheckStatus = deps.runShellcheck(lintShellcheckArgs(files));
  if (shellcheckStatus !== 0) return shellcheckStatus;
  deps.print(`shellcheck OK (${files.length} file(s))`);
  deps.print('── shfmt (-i 2 -ci -bn)');
  const shfmtStatus = deps.runShfmt(lintShfmtArgs(flags, files));
  if (shfmtStatus !== 0) return shfmtStatus;
  deps.print(flags.fix ? 'shfmt rewrote files in place' : 'shfmt OK (no diff)');
  return 0;
}

/** Real deps for the mise task (git listing + shellcheck/shfmt subprocesses). */
export function createDefaultDeps(root: string): LintShellDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    runShellcheck: (args) => spawnSync('shellcheck', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    runShfmt: (args) => spawnSync('shfmt', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
