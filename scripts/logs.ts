// Container logs — TypeScript port of .mise/tasks/logs.sh.
// Follows `podman-compose logs -f <services>` and propagates its exit code.
import { spawnSync } from 'node:child_process';
import { splitUsageFiles } from './lint-lib.ts';

export interface LogsDeps {
  runLogs: (services: string[]) => number;
}

export interface LogsOptions {
  services: string[];
}

/** Resolves the services to follow from env (mise usage_*, space-separated, else app + worker). */
export function resolveLogsOptions(env: Record<string, string | undefined>): LogsOptions {
  const services = splitUsageFiles(env.usage_service);
  return { services: services.length > 0 ? services : ['app', 'worker'] };
}

/** Follows the logs for the services and returns its exit code. */
export function runLogs(options: LogsOptions, deps: LogsDeps): number {
  return deps.runLogs(options.services);
}

/** Real deps for the mise task (podman-compose subprocess). */
export function createDefaultDeps(root: string): LogsDeps {
  return {
    runLogs: (services) =>
      spawnSync('podman-compose', ['logs', '-f', ...services], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
