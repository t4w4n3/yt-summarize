// Web app task — TypeScript port of .mise/tasks/app.sh.
// Creates the jobs data dir and runs the local HTTP server (no container).
import fs from 'node:fs';
import { runNodeServer } from './run-server.ts';

export const APP_ENTRY = 'src/infrastructure/inbound/http.ts';

export interface AppOptions {
  port: string;
  host: string;
  dataDir: string;
}

export interface AppDeps {
  mkdirp: (path: string) => void;
  run: (entry: string, env: Record<string, string>) => Promise<number>;
  print: (line: string) => void;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

/**
 * Resolves the app settings. Precedence mirrors mise: the injected
 * `usage_*` value (flag, else the `env=` var, else the USAGE default)
 * wins, then the plain env var, then the default — so the task also
 * works run directly with node, outside mise (the shell aborted there
 * under `set -u`). Empty counts as unset (shell `${VAR:-default}`).
 * The host default stays loopback: the app has no authentication, so
 * anything but the explicit 0.0.0.0 opt-in must not open the LAN.
 */
export function resolveAppOptions(env: Record<string, string | undefined>): AppOptions {
  return {
    port: firstNonEmpty(env.usage_port, env.PORT, '8080') ?? '8080',
    host: firstNonEmpty(env.usage_host, env.HOST, '127.0.0.1') ?? '127.0.0.1',
    dataDir: firstNonEmpty(env.DATA_DIR, '.local/data') ?? '.local/data',
  };
}

/** Creates the data dir, prints the URL and runs the server. */
export async function runApp(options: AppOptions, deps: AppDeps): Promise<number> {
  deps.mkdirp(options.dataDir);
  deps.print(`App: http://localhost:${options.port}/  (jobs DB in ${options.dataDir})`);
  return deps.run(APP_ENTRY, { PORT: options.port, HOST: options.host, DATA_DIR: options.dataDir });
}

/** Real deps for the mise task (host filesystem + node subprocess). */
export function createDefaultDeps(root: string): AppDeps {
  return {
    mkdirp: (path) => fs.mkdirSync(path, { recursive: true }),
    run: (entry, env) => runNodeServer(entry, env, root),
    print: (line) => console.log(line),
  };
}
