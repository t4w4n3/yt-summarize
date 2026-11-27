// Biome lint — TypeScript port of .mise/tasks/lint-js.sh.
// Runs `biome check --error-on-warnings` (plus --write with --fix) over
// the explicit files, the changed JS/TS/JSON files, or the whole repo.
import { spawnSync } from 'node:child_process';
import { type LintListMode, lintListFiles } from './lint-lib.ts';

export interface LintJsFlags {
  fix: boolean;
  changed: boolean;
}

export interface LintJsDeps {
  listFiles: (kind: string, mode: LintListMode) => string[];
  runBiome: (args: string[]) => number;
  print: (line: string) => void;
}

/** The biome arguments (shell FIX array + TARGETS array). */
export function lintJsArgs(flags: LintJsFlags, targets: string[]): string[] {
  return ['check', '--error-on-warnings', ...(flags.fix ? ['--write'] : []), ...targets];
}

/** Runs biome; returns its exit code (0 with a note when nothing to lint). */
export function runLintJs(flags: LintJsFlags, usageFiles: string[], deps: LintJsDeps): number {
  let targets: string[];
  if (usageFiles.length > 0) targets = usageFiles;
  else if (flags.changed) targets = deps.listFiles('js', '--changed');
  else targets = ['.'];
  if (targets.length === 0) {
    deps.print('no JS/TS/JSON files');
    return 0;
  }
  return deps.runBiome(lintJsArgs(flags, targets));
}

/** Real deps for the mise task (git listing + biome subprocess). */
export function createDefaultDeps(root: string): LintJsDeps {
  return {
    listFiles: (kind, mode) =>
      lintListFiles(kind, mode, (args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        return { stdout: result.stdout ?? '' };
      }),
    runBiome: (args) => spawnSync('biome', args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
