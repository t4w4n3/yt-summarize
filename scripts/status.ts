// Container status — TypeScript port of .mise/tasks/status.sh.
// Runs `podman-compose ps` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface StatusDeps {
  runPs: () => number;
}

/** Runs podman-compose ps and returns its exit code. */
export function runStatus(deps: StatusDeps): number {
  return deps.runPs();
}

/** Real deps for the mise task (podman-compose subprocess). */
export function createDefaultDeps(root: string): StatusDeps {
  return {
    runPs: () => spawnSync('podman-compose', ['ps'], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
