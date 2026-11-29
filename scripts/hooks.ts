// Git hooks installer — TypeScript port of .mise/tasks/hooks.sh.
// Installs pre-commit/pre-push shims routing hk output through
// scripts/hk-hook.sh. Records no metric (the shell version did not either).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';

export const HOOKS = ['pre-commit', 'pre-push'] as const;

/** The shim body written into each hook file. */
export function hookShim(hook: string): string {
  return `#!/bin/sh\ntest "\${HK:-1}" = "0" || exec mise x -- ./scripts/hk-hook.sh ${hook} "$@"\n`;
}

export interface HooksDeps {
  gitHooksDir: () => string | null;
  ensureDir: (dir: string) => void;
  writeHook: (target: string, content: string) => void;
  print: (line: string) => void;
}

/** Installs every hook shim and returns 0 (1 when the hooks dir cannot be resolved). */
export function runHooks(deps: HooksDeps): number {
  const dir = deps.gitHooksDir();
  if (dir === null || dir === '') return 1;
  deps.ensureDir(dir);
  for (const hook of HOOKS) {
    const target = join(dir, hook);
    deps.writeHook(target, hookShim(hook));
    deps.print(`installed ${target}`);
  }
  return 0;
}

/** Real deps for the mise task (git + host filesystem). */
export function createDefaultDeps(root: string): HooksDeps {
  return {
    gitHooksDir: () => {
      const result = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const dir = (result.stdout ?? '').trim();
      return result.status === 0 && dir !== '' ? dir : null;
    },
    ensureDir: (dir) => fs.mkdirSync(dir, { recursive: true }),
    writeHook: (target, content) => {
      fs.writeFileSync(target, content, { mode: 0o755 });
      fs.chmodSync(target, 0o755);
    },
    print: (line) => console.log(line),
  };
}
