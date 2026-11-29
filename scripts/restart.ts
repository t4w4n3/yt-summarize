// Container restart — TypeScript port of .mise/tasks/restart.sh.
// Runs `podman-compose restart <service>` and propagates its exit code.
import { spawnSync } from 'node:child_process';

export interface RestartDeps {
  runRestart: (service: string) => number;
}

export interface RestartOptions {
  service: string;
}

/** Resolves the service to restart from env (mise usage_*, else 'worker'). */
export function resolveRestartOptions(env: Record<string, string | undefined>): RestartOptions {
  const service = env.usage_service;
  return { service: service !== undefined && service !== '' ? service : 'worker' };
}

/** Runs podman-compose restart for the service and returns its exit code. */
export function runRestart(options: RestartOptions, deps: RestartDeps): number {
  return deps.runRestart(options.service);
}

/** Real deps for the mise task (podman-compose subprocess). */
export function createDefaultDeps(root: string): RestartDeps {
  return {
    runRestart: (service) =>
      spawnSync('podman-compose', ['restart', service], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
